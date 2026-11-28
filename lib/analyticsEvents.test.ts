import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeCommand, normalizeReferrer, sanitizeEvent, UNKNOWN_COMMAND } from "./analyticsEvents";
import { browserOf, deviceOf, isBot } from "./userAgent";

test("normalizeCommand keeps built-ins and hides free text", () => {
  assert.equal(normalizeCommand("  HELP "), "help");
  assert.equal(normalizeCommand("theme amber"), "theme");
  assert.equal(normalizeCommand("my email is jane@x.com"), UNKNOWN_COMMAND);
  assert.equal(normalizeCommand("   "), null);
});

test("normalizeReferrer reduces to a clean hostname", () => {
  assert.equal(normalizeReferrer("https://www.linkedin.com/feed/update/123?x=y"), "linkedin.com");
  assert.equal(normalizeReferrer("https://lnkd.in/abc"), "linkedin.com");
  assert.equal(normalizeReferrer("https://t.co/xyz"), "twitter.com");
  assert.equal(normalizeReferrer("Newsletter"), "newsletter");
  assert.equal(normalizeReferrer(""), null);
  assert.equal(normalizeReferrer("not a url <script>"), null);
});

test("sanitizeEvent accepts known events", () => {
  assert.deepEqual(sanitizeEvent({ type: "section", name: "skills" }), { type: "section", name: "skills" });
  assert.deepEqual(sanitizeEvent({ type: "command", name: "snake" }), { type: "command", name: "snake" });
  assert.deepEqual(sanitizeEvent({ type: "click", name: "github.com" }), { type: "click", name: "github.com" });
  assert.deepEqual(sanitizeEvent({ type: "print", name: "ignored" }), { type: "print" });
  assert.deepEqual(
    sanitizeEvent({ type: "pageview", path: "/", ref: "https://www.google.com/search?q=me" }),
    { type: "pageview", path: "/", ref: "google.com" },
  );
});

test("sanitizeEvent rejects anything the site wouldn't send", () => {
  assert.equal(sanitizeEvent(null), null);
  assert.equal(sanitizeEvent({ type: "hack" }), null);
  assert.equal(sanitizeEvent({ type: "section", name: "admin" }), null);
  assert.equal(sanitizeEvent({ type: "command", name: "cat /etc/passwd" }), null);
  assert.equal(sanitizeEvent({ type: "egg", name: "nope" }), null);
  assert.equal(sanitizeEvent({ type: "click", name: "<img src=x>" }), null);
  assert.equal(sanitizeEvent({ type: "engage", value: 0 }), null);
});

test("sanitizeEvent clamps engagement values", () => {
  assert.deepEqual(sanitizeEvent({ type: "engage", value: 99999, value2: 140 }), {
    type: "engage",
    value: 1800,
    value2: 100,
  });
  assert.deepEqual(sanitizeEvent({ type: "pageview", path: "javascript:x" }), {
    type: "pageview",
    path: "/",
    ref: undefined,
  });
});

test("user-agent classification", () => {
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
  const chromeMac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
  const edge = chromeMac + " Edg/124.0";
  assert.equal(deviceOf(iphone), "mobile");
  assert.equal(browserOf(iphone), "Safari");
  assert.equal(deviceOf(chromeMac), "desktop");
  assert.equal(browserOf(chromeMac), "Chrome");
  assert.equal(browserOf(edge), "Edge");
  assert.equal(isBot(chromeMac), false);
  assert.equal(isBot("Googlebot/2.1 (+http://www.google.com/bot.html)"), true);
  assert.equal(isBot("LinkedInBot/1.0"), true);
  assert.equal(isBot(""), true);
});
