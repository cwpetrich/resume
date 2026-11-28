import type { Profile, SocialLink } from "@/lib/data";
import { externalUrl } from "@/lib/url";

const links = [
  { href: "#about", label: "about" },
  { href: "#skills", label: "skills" },
  { href: "#education", label: "education" },
  { href: "#experience", label: "experience" },
  { href: "#projects", label: "projects" },
  { href: "#terminal", label: "play" },
];

/**
 * Sticky top bar, styled as a shell path bar. The second row holds contact
 * info so it stays on screen however far down the visitor scrolls. On phones
 * only the short labels are shown; the full handles appear from `sm` up.
 */
export default function Nav({
  profile,
  socials,
}: {
  profile: Profile;
  socials: SocialLink[];
}) {
  // Email lives on the profile; show it first.
  const contacts: SocialLink[] = [
    { label: "Email", handle: profile.email, href: `mailto:${profile.email}` },
    ...socials.filter((s) => s.label !== "Email"),
  ];

  return (
    <nav className="no-print sticky top-0 z-30 border-b border-term-border bg-term-bg/85 backdrop-blur">
      <div className="mx-auto max-w-3xl px-5 py-2.5 text-xs sm:text-sm">
        <div className="flex items-center justify-between">
          <a href="#top" className="font-bold text-term-accent text-glow">
            {profile.username}@{profile.host}
          </a>
          <ul className="hidden gap-5 text-term-dim md:flex">
            {links.map((l) => (
              <li key={l.href}>
                <a href={l.href} className="transition-colors hover:text-term-accent">
                  {l.label}
                </a>
              </li>
            ))}
          </ul>
        </div>

        <ul
          aria-label="Contact"
          className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] sm:text-xs"
        >
          <li className="select-none text-term-dim">
            <span className="text-term-accent">$</span> ./contact.sh
          </li>
          {contacts.map((c) => {
            const href = externalUrl(c.href);
            const external = /^https?:/i.test(href);
            return (
              <li key={c.label}>
                <a
                  href={href}
                  target={external ? "_blank" : undefined}
                  rel={external ? "noopener noreferrer" : undefined}
                  title={`${c.label}: ${c.handle}`}
                  className="text-term-fg transition-colors hover:text-term-accent hover:underline"
                >
                  <span className="text-term-accent sm:hidden">{c.label.toLowerCase()}</span>
                  <span className="hidden sm:inline">
                    <span className="text-term-dim">{c.label.toLowerCase()}:</span> {c.handle}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
