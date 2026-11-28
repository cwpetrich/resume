"use client";

import { useEffect } from "react";
import { SECTIONS } from "@/lib/analyticsEvents";
import { flush, track, trackEvent } from "@/lib/track";

/**
 * Page-level tracking, mounted once on the public page. Records:
 *  - the page view (+ referrer / utm_source)
 *  - which sections scroll into view
 *  - outbound link clicks (hostname only) and email / phone clicks
 *  - print / save-as-PDF
 *  - visible time on page and max scroll depth (sent when the tab is hidden)
 * Renders nothing.
 */
export default function Analytics() {
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const ref = params.get("utm_source") || params.get("ref") || document.referrer;
    const selfRef = ref && ref.includes(location.host);
    trackEvent({ type: "pageview", path: location.pathname, ref: selfRef ? "" : ref });

    /* Sections reached: fire once when a section crosses the middle band. */
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = e.target.id;
          if (e.isIntersecting && !seen.has(id)) {
            seen.add(id);
            track("section", id);
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "-35% 0px -55% 0px" },
    );
    SECTIONS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });

    /* Outbound clicks (delegated). In-page #anchors aren't recorded. */
    const onClick = (ev: MouseEvent) => {
      const a = (ev.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      if (a.protocol === "mailto:") return track("click", "email");
      if (a.protocol === "tel:") return track("click", "phone");
      if (a.host && a.host !== location.host) {
        track("click", a.hostname.replace(/^www\./, "").toLowerCase());
      }
    };
    document.addEventListener("click", onClick, true);

    /* Print / save as PDF (button, terminal `resume`, or Ctrl-P). */
    const onPrint = () => {
      track("print");
      flush();
    };
    window.addEventListener("beforeprint", onPrint);

    /* Visible time + scroll depth, reported in chunks whenever the tab hides. */
    let visibleSince = document.visibilityState === "visible" ? Date.now() : 0;
    let maxScroll = 0;
    const onScroll = () => {
      const h = document.documentElement.scrollHeight - innerHeight;
      const pct = h > 0 ? (scrollY / h) * 100 : 100;
      if (pct > maxScroll) maxScroll = pct;
    };
    onScroll();
    const report = () => {
      if (!visibleSince) return;
      const sec = Math.round((Date.now() - visibleSince) / 1000);
      visibleSince = 0;
      if (sec > 0) trackEvent({ type: "engage", value: sec, value2: Math.round(maxScroll) });
      flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") report();
      else visibleSince = Date.now();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", report);

    return () => {
      io.disconnect();
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeprint", onPrint);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", report);
    };
  }, []);

  return null;
}
