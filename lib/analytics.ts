import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getDb } from "./db";
import type { ClientEvent } from "./analyticsEvents";

/**
 * First-party, cookie-free visitor analytics stored in the site's SQLite DB.
 *
 * Privacy model:
 *  - No cookies or browser storage. A "session" is one page load (random id
 *    held in memory by the tracker).
 *  - No raw IPs are stored. A visitor is sha256(dailySalt + IP + UA); the salt
 *    is random, rotates at UTC midnight and old salts are deleted, so hashes
 *    can't be linked across days or reversed. Consequence: "unique visitors"
 *    is counted per day (a returning visitor counts once per day they visit).
 *  - Free text (e.g. what someone types in the terminal) is never stored.
 *  - Events older than RETENTION_DAYS are pruned.
 */

const RETENTION_DAYS = 400;
const DAY_MS = 86_400_000;

export type RequestMeta = {
  ip: string;
  ua: string;
  device: string;
  browser: string;
  country: string | null;
};

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let cachedSalt: { day: string; salt: string } | null = null;

function saltFor(day: string): string {
  if (cachedSalt?.day === day) return cachedSalt.salt;
  const db = getDb();
  const row = db
    .prepare("SELECT salt FROM analytics_salt WHERE day = ?")
    .get(day) as { salt: string } | undefined;
  let salt = row?.salt;
  if (!salt) {
    salt = randomBytes(32).toString("hex");
    db.prepare("INSERT OR IGNORE INTO analytics_salt (day, salt) VALUES (?, ?)").run(day, salt);
    // Re-read in case another request won the race.
    salt = (db.prepare("SELECT salt FROM analytics_salt WHERE day = ?").get(day) as { salt: string }).salt;
    // New day: forget old salts and prune expired events.
    db.prepare("DELETE FROM analytics_salt WHERE day <> ?").run(day);
    db.prepare("DELETE FROM events WHERE ts < ?").run(Date.now() - RETENTION_DAYS * DAY_MS);
  }
  cachedSalt = { day, salt };
  return salt;
}

export function visitorHash(ip: string, ua: string, now = Date.now()): string {
  return createHash("sha256")
    .update(`${saltFor(utcDay(now))}|${ip}|${ua}`)
    .digest("hex")
    .slice(0, 24);
}

/* --------------------------- basic rate limiting -------------------------- */
// In-memory, per visitor hash. Plenty for a single-process PM2 app.
const RATE_LIMIT = 300; // events per visitor per hour
const buckets = new Map<string, { start: number; count: number }>();

export function rateLimited(visitor: string, n: number, now = Date.now()): boolean {
  const b = buckets.get(visitor);
  if (!b || now - b.start > 3_600_000) {
    if (buckets.size > 10_000) buckets.clear();
    buckets.set(visitor, { start: now, count: n });
    return n > RATE_LIMIT;
  }
  b.count += n;
  return b.count > RATE_LIMIT;
}

export function recordEvents(
  events: ClientEvent[],
  session: string,
  meta: RequestMeta,
) {
  const now = Date.now();
  const visitor = visitorHash(meta.ip, meta.ua, now);
  if (rateLimited(visitor, events.length, now)) return;

  const db = getDb();
  const ins = db.prepare(
    `INSERT INTO events (ts, visitor, session, type, name, value, value2, path, ref, device, browser, country)
     VALUES (@ts, @visitor, @session, @type, @name, @value, @value2, @path, @ref, @device, @browser, @country)`,
  );
  db.transaction(() => {
    for (const e of events) {
      const isPv = e.type === "pageview";
      ins.run({
        ts: now,
        visitor,
        session,
        type: e.type,
        name: e.name ?? null,
        value: e.value ?? null,
        value2: e.value2 ?? null,
        path: isPv ? e.path ?? "/" : null,
        ref: isPv ? e.ref ?? null : null,
        device: isPv ? meta.device : null,
        browser: isPv ? meta.browser : null,
        country: isPv ? meta.country : null,
      });
    }
  })();
}

/* -------------------------------- reporting ------------------------------- */

export type Count = { name: string; count: number };

export type AnalyticsSummary = {
  days: number;
  totals: {
    pageviews: number;
    visitors: number;
    sessions: number;
    avgEngagedSec: number;
    avgScrollPct: number;
    prints: number;
    terminalSessions: number;
    clickSessions: number;
    eggSessions: number;
  };
  daily: { day: string; pageviews: number; visitors: number }[];
  referrers: Count[];
  devices: Count[];
  browsers: Count[];
  countries: Count[];
  sections: Count[]; // sessions that reached each section
  clicks: Count[];
  commands: Count[];
  eggs: Count[];
  recent: RecentSession[];
};

export type RecentSession = {
  session: string;
  start: number;
  ref: string | null;
  device: string | null;
  browser: string | null;
  country: string | null;
  engagedSec: number;
  scrollPct: number;
  sections: number;
  commands: number;
  clicks: string | null;
  eggs: string | null;
  printed: number;
};

export function getAnalyticsSummary(days: number): AnalyticsSummary {
  const db = getDb();
  const since = Date.now() - days * DAY_MS;
  const all = <T>(sql: string, ...params: unknown[]) =>
    db.prepare(sql).all(since, ...params) as T[];
  const one = <T>(sql: string) => db.prepare(sql).get(since) as T;

  const counts = (type: string, distinctSessions = false) =>
    all<Count>(
      `SELECT name, ${distinctSessions ? "COUNT(DISTINCT session)" : "COUNT(*)"} AS count
         FROM events WHERE ts >= ? AND type = ? AND name IS NOT NULL
        GROUP BY name ORDER BY count DESC, name LIMIT 25`,
      type,
    );
  const pvCounts = (col: "ref" | "device" | "browser" | "country") =>
    all<Count>(
      `SELECT COALESCE(${col}, '(direct / unknown)') AS name, COUNT(*) AS count
         FROM events WHERE ts >= ? AND type = 'pageview'
        GROUP BY 1 ORDER BY count DESC, name LIMIT 15`,
    );

  const base = one<{ pageviews: number; sessions: number }>(
    `SELECT COUNT(*) AS pageviews, COUNT(DISTINCT session) AS sessions
       FROM events WHERE ts >= ? AND type = 'pageview'`,
  );
  // visitor hashes rotate daily, so distinct (day, visitor) = sum of daily uniques
  const visitors = one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (
       SELECT DISTINCT date(ts / 1000, 'unixepoch', 'localtime'), visitor
         FROM events WHERE ts >= ? AND type = 'pageview')`,
  ).n;
  const engage = one<{ sec: number | null; scroll: number | null }>(
    `SELECT AVG(sec) AS sec, AVG(scroll) AS scroll FROM (
       SELECT SUM(value) AS sec, MAX(value2) AS scroll
         FROM events WHERE ts >= ? AND type = 'engage' GROUP BY session)`,
  );
  const distinctSessions = (type: string) =>
    (db
      .prepare(`SELECT COUNT(DISTINCT session) AS n FROM events WHERE ts >= ? AND type = ?`)
      .get(since, type) as { n: number }).n;
  const prints = (db
    .prepare(`SELECT COUNT(*) AS n FROM events WHERE ts >= ? AND type = 'print'`)
    .get(since) as { n: number }).n;

  // Daily series, with empty days filled in so the chart has no gaps.
  const rows = all<{ day: string; pageviews: number; visitors: number }>(
    `SELECT date(ts / 1000, 'unixepoch', 'localtime') AS day,
            COUNT(*) AS pageviews, COUNT(DISTINCT visitor) AS visitors
       FROM events WHERE ts >= ? AND type = 'pageview'
      GROUP BY day ORDER BY day`,
  );
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const daily: AnalyticsSummary["daily"] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * DAY_MS);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    daily.push(byDay.get(day) ?? { day, pageviews: 0, visitors: 0 });
  }

  const recent = db
    .prepare(
      `SELECT s.session, s.start, pv.ref, pv.device, pv.browser, pv.country,
              COALESCE(s.engaged, 0) AS engagedSec, COALESCE(s.scroll, 0) AS scrollPct,
              s.sections, s.commands, s.clicks, s.eggs, s.printed
         FROM (
           SELECT session, MIN(ts) AS start,
                  SUM(CASE WHEN type = 'engage' THEN value END) AS engaged,
                  MAX(CASE WHEN type = 'engage' THEN value2 END) AS scroll,
                  COUNT(DISTINCT CASE WHEN type = 'section' THEN name END) AS sections,
                  SUM(type = 'command') AS commands,
                  GROUP_CONCAT(DISTINCT CASE WHEN type = 'click' THEN name END) AS clicks,
                  GROUP_CONCAT(DISTINCT CASE WHEN type = 'egg' THEN name END) AS eggs,
                  SUM(type = 'print') AS printed
             FROM events WHERE ts >= ?
            GROUP BY session
         ) s
         JOIN events pv ON pv.session = s.session AND pv.type = 'pageview'
        GROUP BY s.session
        ORDER BY s.start DESC
        LIMIT 30`,
    )
    .all(since) as RecentSession[];

  return {
    days,
    totals: {
      pageviews: base.pageviews,
      visitors,
      sessions: base.sessions,
      avgEngagedSec: Math.round(engage.sec ?? 0),
      avgScrollPct: Math.round(engage.scroll ?? 0),
      prints,
      terminalSessions: distinctSessions("command"),
      clickSessions: distinctSessions("click"),
      eggSessions: distinctSessions("egg"),
    },
    daily,
    referrers: pvCounts("ref"),
    devices: pvCounts("device"),
    browsers: pvCounts("browser"),
    countries: pvCounts("country"),
    sections: counts("section", true),
    clicks: counts("click"),
    commands: counts("command"),
    eggs: counts("egg", true),
    recent,
  };
}
