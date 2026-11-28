/**
 * Shared analytics vocabulary — imported by the browser tracker AND the
 * /api/track route, so the server can reject anything the site never sends.
 * Pure (no DOM, no Node APIs) so it's unit-testable.
 */

export const EVENT_TYPES = [
  "pageview", // page load (carries referrer / device)
  "section", // a résumé section scrolled into view (name = section id)
  "click", // outbound link click (name = hostname, "email" or "phone")
  "command", // terminal command run (name = built-in command, or "(unknown)")
  "egg", // easter egg found (name = which one)
  "print", // print / save-as-PDF dialog opened
  "engage", // visible time chunk (value = seconds, value2 = max scroll %)
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const SECTIONS = [
  "about",
  "skills",
  "education",
  "experience",
  "projects",
  "terminal",
] as const;

/**
 * Every built-in terminal command. Anything else a visitor types is recorded
 * only as "(unknown)" — free text can contain personal details, so we never
 * store it.
 */
export const TERMINAL_COMMANDS = [
  "help", "ls", "whoami", "about", "skills", "experience", "work", "projects",
  "education", "contact", "resume", "download", "theme", "banner", "games",
  "clear", "cls", "snake", "matrix", "guess", "sudo", "rm", "vim", "vi",
  "exit", "logout", "coffee", "☕", "date", "echo", "pwd",
] as const;
export const UNKNOWN_COMMAND = "(unknown)";

export const EASTER_EGGS = [
  "konami",
  "snake",
  "matrix",
  "guess-start",
  "guess-win",
  "sudo",
  "rm-rf",
  "vim",
  "coffee",
  "theme",
] as const;

export type ClientEvent = {
  type: EventType;
  name?: string;
  value?: number;
  value2?: number;
  /** pageview only */
  path?: string;
  ref?: string;
};

const SECTION_SET = new Set<string>(SECTIONS);
const COMMAND_SET = new Set<string>([...TERMINAL_COMMANDS, UNKNOWN_COMMAND]);
const EGG_SET = new Set<string>(EASTER_EGGS);
const TYPE_SET = new Set<string>(EVENT_TYPES);
const HOST_RE = /^[a-z0-9.-]{1,253}$/;

/** Map whatever the visitor typed to a storable command name. */
export function normalizeCommand(raw: string): string | null {
  const cmd = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!cmd) return null;
  return COMMAND_SET.has(cmd) ? cmd : UNKNOWN_COMMAND;
}

const clampInt = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(max, Math.max(min, Math.round(v)))
    : undefined;

/**
 * Validate one untrusted event from the network. Returns a cleaned event, or
 * null if it isn't something this site would ever send.
 */
export function sanitizeEvent(input: unknown): ClientEvent | null {
  if (!input || typeof input !== "object") return null;
  const e = input as Record<string, unknown>;
  if (typeof e.type !== "string" || !TYPE_SET.has(e.type)) return null;
  const type = e.type as EventType;
  const name = typeof e.name === "string" ? e.name.slice(0, 253) : undefined;

  switch (type) {
    case "pageview": {
      const path =
        typeof e.path === "string" && e.path.startsWith("/")
          ? e.path.slice(0, 200)
          : "/";
      const ref = typeof e.ref === "string" ? normalizeReferrer(e.ref) : null;
      return { type, path, ref: ref ?? undefined };
    }
    case "section":
      return name && SECTION_SET.has(name) ? { type, name } : null;
    case "command":
      return name && COMMAND_SET.has(name) ? { type, name } : null;
    case "egg":
      return name && EGG_SET.has(name) ? { type, name } : null;
    case "click":
      return name && (name === "email" || name === "phone" || HOST_RE.test(name))
        ? { type, name }
        : null;
    case "print":
      return { type };
    case "engage": {
      const value = clampInt(e.value, 0, 1800); // ≤30 min per chunk
      if (!value) return null;
      return { type, value, value2: clampInt(e.value2, 0, 100) ?? 0 };
    }
  }
}

/**
 * Reduce a referrer URL (or utm_source) to a bare, lowercase hostname without
 * "www." / "m." / "l." prefixes, so "https://www.linkedin.com/feed/..." and
 * "https://lnkd.in/x" both read as a clean source. Paths are dropped — they
 * can carry personal identifiers.
 */
export function normalizeReferrer(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  let host: string;
  try {
    host = new URL(s.includes("://") ? s : `https://${s}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^(www|m|l|lm|mobile)\./, "");
  if (host === "lnkd.in") host = "linkedin.com";
  if (host === "t.co") host = "twitter.com";
  return HOST_RE.test(host) ? host : null;
}
