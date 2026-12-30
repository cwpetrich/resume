import type { Profile, SocialLink } from "@/lib/data";

/**
 * Printable cover letter: same letterhead language as <ResumeDocument>, then
 * the date and the letter body. Used by the admin tailored-résumé viewer.
 */
export default function CoverLetterDocument({
  profile,
  socials,
  letter,
  date = new Date(),
}: {
  profile: Profile;
  socials: SocialLink[];
  letter: string;
  date?: Date;
}) {
  const formatted = date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  return (
    <>
      <header className="border-b border-black pb-2">
        <h1 className="font-mono text-2xl font-bold">{profile.name}</h1>
        <p className="text-base">{profile.title}</p>
        <p className="mt-1 text-xs">
          <a href={`mailto:${profile.email}`}>{profile.email}</a>
          {socials.map((s) => (
            <span key={s.label}>
              {" · "}
              <a href={s.href}>{contactText(s)}</a>
            </span>
          ))}
          {` · ${profile.location}`}
        </p>
      </header>

      <p className="mt-6 text-sm">{formatted}</p>

      <div className="mt-6 whitespace-pre-wrap text-sm">{letter}</div>
    </>
  );
}

function contactText(s: SocialLink): string {
  return /^https?:\/\//.test(s.href)
    ? s.href.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")
    : s.handle;
}
