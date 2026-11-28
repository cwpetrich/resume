import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/auth";
import { getAnalyticsSummary, type Count, type RecentSession } from "@/lib/analytics";
import LogoutButton from "@/components/admin/LogoutButton";

export const metadata = { title: "Analytics", robots: { index: false } };
export const dynamic = "force-dynamic";

const RANGES = [7, 30, 90, 365];

const fmtDuration = (sec: number) =>
  sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`;
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: { days?: string };
}) {
  if (!(await getCurrentSession())) redirect("/login?next=/admin/analytics");

  const requested = Number(searchParams.days);
  const days = RANGES.includes(requested) ? requested : 30;
  const a = getAnalyticsSummary(days);
  const t = a.totals;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-term-border bg-term-bg/90 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-3">
          <div className="flex items-baseline gap-3">
            <Link href="/admin" className="text-sm font-bold text-term-accent text-glow">
              admin
            </Link>
            <span className="text-xs text-term-dim">/ analytics</span>
          </div>
          <div className="flex items-center gap-3">
            <Link href="/" target="_blank" className="text-xs text-term-dim hover:text-term-accent">
              view site ↗
            </Link>
            <LogoutButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-5 py-8">
        {/* Range filter */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-term-dim">range:</span>
          {RANGES.map((r) => (
            <Link
              key={r}
              href={`/admin/analytics?days=${r}`}
              className={
                "rounded border px-2.5 py-1 " +
                (r === days
                  ? "border-term-accent bg-term-accent/10 text-term-accent"
                  : "border-term-border text-term-dim hover:text-term-accent")
              }
            >
              {r === 365 ? "1y" : `${r}d`}
            </Link>
          ))}
        </div>

        {/* KPI tiles */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="page views" value={t.pageviews} />
          <Stat label="unique visitors" value={t.visitors} hint="counted per day" />
          <Stat label="avg. time on page" value={fmtDuration(t.avgEngagedSec)} hint={`avg. scroll ${t.avgScrollPct}%`} />
          <Stat label="résumé PDFs" value={t.prints} hint="print dialog opened" />
          <Stat label="used the terminal" value={`${pct(t.terminalSessions, t.sessions)}%`} hint={`${t.terminalSessions} of ${t.sessions} visits`} />
          <Stat label="clicked a link" value={`${pct(t.clickSessions, t.sessions)}%`} hint={`${t.clickSessions} of ${t.sessions} visits`} />
          <Stat label="found an easter egg" value={`${pct(t.eggSessions, t.sessions)}%`} hint={`${t.eggSessions} of ${t.sessions} visits`} />
          <Stat label="reached the terminal" value={`${pct(a.sections.find((s) => s.name === "terminal")?.count ?? 0, t.sessions)}%`} hint="scrolled to the bottom" />
        </div>

        <Panel title="page views per day">
          <DailyChart daily={a.daily} />
        </Panel>

        <div className="grid gap-6 md:grid-cols-2">
          <Panel title="where visitors came from">
            <BarList rows={a.referrers} total={t.pageviews} />
          </Panel>
          <Panel title="sections reached" note="% of visits that scrolled each section into view">
            <BarList rows={a.sections} total={t.sessions} asPercent />
          </Panel>
          <Panel title="links clicked">
            <BarList rows={a.clicks} />
          </Panel>
          <Panel title="terminal commands" note="free text is never stored — anything unrecognised is “(unknown)”">
            <BarList rows={a.commands} />
          </Panel>
          <Panel title="easter eggs found" note="visits that found each one">
            <BarList rows={a.eggs} total={t.sessions} />
          </Panel>
          <Panel title="devices & browsers">
            <BarList rows={a.devices} total={t.pageviews} />
            <div className="mt-4 border-t border-term-border pt-4">
              <BarList rows={a.browsers} total={t.pageviews} />
            </div>
          </Panel>
          {a.countries.some((c) => c.name !== "(direct / unknown)") && (
            <Panel title="countries">
              <BarList rows={a.countries} total={t.pageviews} />
            </Panel>
          )}
        </div>

        <Panel title="recent visits" note="one row per page load">
          <RecentTable rows={a.recent} />
        </Panel>

        <p className="text-xs leading-relaxed text-term-dim">
          Cookie-free and first-party: events live in this site&apos;s SQLite DB. No raw IPs
          are stored — visitors are identified by a hash that rotates daily, so a returning
          visitor counts once per day. Your own visits are skipped while you&apos;re logged in.
          Events older than ~13 months are pruned.
        </p>
      </main>
    </div>
  );
}

/* --------------------------------- pieces --------------------------------- */

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-term-border bg-term-panel p-4">
      <div className="text-xs text-term-dim">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-term-fg">
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
      {hint && <div className="mt-1 text-[11px] text-term-dim">{hint}</div>}
    </div>
  );
}

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-term-border bg-term-panel p-5">
      <h2 className="text-sm text-term-fg">
        <span className="text-term-accent">#</span> {title}
      </h2>
      {note && <p className="mt-1 text-[11px] text-term-dim">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

const Empty = () => <p className="text-xs text-term-dim">no data yet</p>;

/** Ranked horizontal bars — doubles as the data table. */
function BarList({ rows, total, asPercent }: { rows: Count[]; total?: number; asPercent?: boolean }) {
  if (!rows.length) return <Empty />;
  const max = Math.max(...rows.map((r) => r.count));
  return (
    <ul className="space-y-1.5 text-xs">
      {rows.map((r) => (
        <li key={r.name} className="relative flex items-center justify-between gap-3 py-1 pl-2 pr-1">
          <div
            className="absolute inset-y-0 left-0 rounded bg-term-accent/15"
            style={{ width: `${Math.max(2, (r.count / max) * 100)}%` }}
            aria-hidden
          />
          <span className="relative truncate text-term-fg">{r.name}</span>
          <span className="relative shrink-0 tabular-nums text-term-dim">
            {asPercent && total ? (
              `${pct(r.count, total)}%`
            ) : (
              <>
                {r.count.toLocaleString()}
                {total ? <span className="ml-2 opacity-70">{pct(r.count, total)}%</span> : null}
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function DailyChart({ daily }: { daily: { day: string; pageviews: number; visitors: number }[] }) {
  const max = Math.max(1, ...daily.map((d) => d.pageviews));
  if (daily.every((d) => d.pageviews === 0)) return <Empty />;
  const fmt = (day: string) =>
    new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const labelEvery = Math.ceil(daily.length / 8);
  return (
    <div>
      <div className="flex items-baseline justify-between text-[11px] text-term-dim">
        <span>max {max.toLocaleString()}/day</span>
      </div>
      <div className="mt-2 flex h-40 items-end gap-[2px] border-b border-term-border">
        {daily.map((d) => (
          <div key={d.day} className="group relative flex h-full flex-1 items-end">
            <div
              className="w-full rounded-t-[4px] bg-term-accent/70 transition-colors group-hover:bg-term-accent"
              style={{ height: d.pageviews ? `${Math.max(2, (d.pageviews / max) * 100)}%` : 0 }}
            />
            {/* hover tooltip; the column is the hit target, wider than the bar */}
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded border border-term-border bg-term-bg px-2 py-1 text-[11px] text-term-fg shadow-lg group-hover:block">
              <div className="text-term-dim">{fmt(d.day)}</div>
              <div>{d.pageviews} views · {d.visitors} visitors</div>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-[2px] text-[10px] text-term-dim">
        {daily.map((d, i) => (
          <div key={d.day} className="flex-1 overflow-visible whitespace-nowrap">
            {i % labelEvery === 0 ? fmt(d.day) : ""}
          </div>
        ))}
      </div>
    </div>
  );
}

function RecentTable({ rows }: { rows: RecentSession[] }) {
  if (!rows.length) return <Empty />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-xs">
        <thead className="text-term-dim">
          <tr className="border-b border-term-border">
            <th className="py-2 pr-3 font-normal">when</th>
            <th className="py-2 pr-3 font-normal">from</th>
            <th className="py-2 pr-3 font-normal">device</th>
            <th className="py-2 pr-3 font-normal">time</th>
            <th className="py-2 pr-3 font-normal">scroll</th>
            <th className="py-2 pr-3 font-normal">did</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const did = [
              r.commands ? `${r.commands} cmd${r.commands === 1 ? "" : "s"}` : null,
              r.printed ? "saved PDF" : null,
              r.clicks ? `→ ${r.clicks.split(",").join(", ")}` : null,
              r.eggs ? `★ ${r.eggs.split(",").join(", ")}` : null,
            ].filter(Boolean);
            return (
              <tr key={r.session} className="border-b border-term-border/50 align-top">
                <td className="py-2 pr-3 whitespace-nowrap text-term-dim">
                  {new Date(r.start).toLocaleString("en-US", {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </td>
                <td className="py-2 pr-3 text-term-fg">{r.ref ?? "direct"}</td>
                <td className="py-2 pr-3 text-term-dim">
                  {[r.device, r.browser, r.country].filter(Boolean).join(" · ")}
                </td>
                <td className="py-2 pr-3 tabular-nums text-term-dim">{fmtDuration(r.engagedSec)}</td>
                <td className="py-2 pr-3 tabular-nums text-term-dim">{r.scrollPct}%</td>
                <td className="py-2 pr-3 text-term-fg">{did.length ? did.join(" · ") : <span className="text-term-dim">just looked</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
