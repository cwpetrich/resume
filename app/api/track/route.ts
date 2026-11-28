import { NextResponse, type NextRequest } from "next/server";
import { recordEvents } from "@/lib/analytics";
import { sanitizeEvent, type ClientEvent } from "@/lib/analyticsEvents";
import { browserOf, deviceOf, isBot } from "@/lib/userAgent";
import { SESSION_COOKIE, verifySession } from "@/lib/session";

export const runtime = "nodejs"; // better-sqlite3
export const dynamic = "force-dynamic";

const SESSION_RE = /^[A-Za-z0-9-]{8,64}$/;
const MAX_BODY = 8_000;
const MAX_EVENTS = 25;
const ok = () => new NextResponse(null, { status: 204 });

/**
 * Receives analytics beacons from components/Analytics.tsx. Always answers 204
 * (even for rejected input) so it gives nothing away and never breaks the page.
 */
export async function POST(req: NextRequest) {
  try {
    const ua = req.headers.get("user-agent") ?? "";
    if (isBot(ua)) return ok();
    // Don't count the site owner browsing their own site while logged in.
    if (await verifySession(req.cookies.get(SESSION_COOKIE)?.value)) return ok();

    const text = await req.text();
    if (text.length > MAX_BODY) return ok();
    const body = JSON.parse(text) as { session?: unknown; events?: unknown };
    if (typeof body.session !== "string" || !SESSION_RE.test(body.session)) return ok();
    if (!Array.isArray(body.events)) return ok();

    const events = body.events
      .slice(0, MAX_EVENTS)
      .map(sanitizeEvent)
      .filter((e): e is ClientEvent => e !== null);
    if (!events.length) return ok();

    // Behind the reverse proxy the client IP is the first X-Forwarded-For hop.
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      req.ip ||
      "0.0.0.0";
    // Only present if the proxy/CDN adds one (e.g. Cloudflare).
    const country =
      req.headers.get("cf-ipcountry") ?? req.headers.get("x-country-code") ?? null;

    recordEvents(events, body.session, {
      ip,
      ua,
      device: deviceOf(ua),
      browser: browserOf(ua),
      country: country && /^[A-Z]{2}$/.test(country) && country !== "XX" ? country : null,
    });
  } catch {
    // Malformed JSON etc. — ignore.
  }
  return ok();
}
