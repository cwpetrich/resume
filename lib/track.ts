"use client";

import { normalizeCommand, type ClientEvent, type EventType } from "./analyticsEvents";

/**
 * Browser-side event sender. Events are queued briefly and flushed in one
 * beacon (sendBeacon survives page unloads). The session id lives only in
 * memory — no cookies, no localStorage.
 */

const ENDPOINT = "/api/track";

const sessionId =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

let queue: ClientEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function disabled(): boolean {
  if (typeof window === "undefined") return true;
  // Skip automated/headless browsers (scrapers, link-preview renderers).
  return navigator.webdriver === true;
}

export function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!queue.length) return;
  const body = JSON.stringify({ session: sessionId, events: queue });
  queue = [];
  try {
    if (navigator.sendBeacon?.(ENDPOINT, body)) return;
  } catch {
    /* fall through */
  }
  fetch(ENDPOINT, { method: "POST", body, keepalive: true }).catch(() => {});
}

export function trackEvent(event: ClientEvent) {
  if (disabled()) return;
  queue.push(event);
  if (queue.length >= 20) flush();
  else if (!timer) timer = setTimeout(flush, 1500);
}

export function track(type: EventType, name?: string) {
  trackEvent({ type, name });
}

/** Record a terminal command — only the built-in command name, never the text. */
export function trackCommand(raw: string) {
  const name = normalizeCommand(raw);
  if (name) track("command", name);
}
