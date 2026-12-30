import "server-only";
import { cache } from "react";
import { getDb } from "./db";
import type {
  ResumeData,
  Profile,
  SocialLink,
  Job,
  Highlight,
  SkillGroup,
  Project,
  SchoolEntry,
  TailoredResumeRecord,
  TailorDraft,
} from "./data";
import {
  mergeDraft,
  type Clarification,
  type TailorDraftPatch,
  type TailoringReport,
} from "./tailorPlan";

const j = <T>(s: string): T => JSON.parse(s) as T;

/**
 * Highlights used to be stored as plain strings. Normalize on read so any
 * highlight written before the Highlight{text,category} schema still loads
 * correctly — no DB migration needed, old data just comes back uncategorized.
 */
function normalizeHighlights(raw: unknown): Highlight[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((h) =>
    typeof h === "string" ? { text: h } : (h as Highlight),
  );
}

/**
 * Read the full résumé from SQLite and assemble it into the shape the UI
 * consumes. Wrapped in React.cache so multiple server components in one request
 * share a single read.
 */
export const getResumeData = cache((): ResumeData => {
  const db = getDb();

  const p = db.prepare("SELECT * FROM profile WHERE id = 1").get() as
    | Record<string, string>
    | undefined;

  // Fallback (should never happen — DB seeds on creation) keeps the page alive.
  const profile: Profile = p
    ? {
        name: p.name,
        username: p.username,
        host: p.host,
        title: p.title,
        tagline: p.tagline,
        location: p.location,
        email: p.email,
        about: j<string[]>(p.about),
        stats: j<{ label: string; value: string }[]>(p.stats),
      }
    : {
        name: "",
        username: "user",
        host: "localhost",
        title: "",
        tagline: "",
        location: "",
        email: "",
        about: [],
        stats: [],
      };

  const socials = (
    db.prepare("SELECT label, handle, href FROM socials ORDER BY sort").all() as SocialLink[]
  );

  const experience = (
    db
      .prepare("SELECT * FROM experience ORDER BY sort")
      .all() as Record<string, string>[]
  ).map<Job>((r) => ({
    company: r.company,
    role: r.role,
    period: r.period,
    location: r.location,
    summary: r.summary,
    highlights: normalizeHighlights(j<unknown[]>(r.highlights)),
    stack: j<string[]>(r.stack),
  }));

  const skills = (
    db.prepare("SELECT label, items FROM skills ORDER BY sort").all() as Record<
      string,
      string
    >[]
  ).map<SkillGroup>((r) => ({ label: r.label, items: j<string[]>(r.items) }));

  const projects = (
    db
      .prepare("SELECT * FROM projects ORDER BY sort")
      .all() as Record<string, string | null>[]
  ).map<Project>((r) => ({
    name: r.name as string,
    slug: r.slug as string,
    description: r.description as string,
    stack: j<string[]>(r.stack as string),
    href: r.href || undefined,
    repo: r.repo || undefined,
  }));

  const education = (
    db
      .prepare("SELECT * FROM education ORDER BY sort")
      .all() as Record<string, string | null>[]
  ).map<SchoolEntry>((r) => ({
    school: r.school as string,
    credential: r.credential as string,
    period: r.period as string,
    detail: r.detail || undefined,
  }));

  return { profile, socials, experience, skills, projects, education };
});

/* -------------------------------------------------------------------------- */
/*  Writes — each replaces a whole section transactionally.                   */
/* -------------------------------------------------------------------------- */

export function saveProfile(profile: Profile) {
  getDb()
    .prepare(
      `UPDATE profile SET name=@name, username=@username, host=@host, title=@title,
         tagline=@tagline, location=@location, email=@email, about=@about, stats=@stats
       WHERE id = 1`,
    )
    .run({
      ...profile,
      about: JSON.stringify(profile.about),
      stats: JSON.stringify(profile.stats),
    });
}

export function saveSocials(socials: SocialLink[]) {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM socials").run();
    const ins = db.prepare(
      "INSERT INTO socials (sort, label, handle, href) VALUES (?, ?, ?, ?)",
    );
    socials.forEach((s, i) => ins.run(i, s.label, s.handle, s.href));
  })();
}

export function saveExperience(jobs: Job[]) {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM experience").run();
    const ins = db.prepare(
      `INSERT INTO experience (sort, company, role, period, location, summary, highlights, stack)
       VALUES (@sort, @company, @role, @period, @location, @summary, @highlights, @stack)`,
    );
    jobs.forEach((job, i) =>
      ins.run({
        ...job,
        sort: i,
        highlights: JSON.stringify(job.highlights),
        stack: JSON.stringify(job.stack),
      }),
    );
  })();
}

export function saveSkills(groups: SkillGroup[]) {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM skills").run();
    const ins = db.prepare(
      "INSERT INTO skills (sort, label, items) VALUES (?, ?, ?)",
    );
    groups.forEach((g, i) => ins.run(i, g.label, JSON.stringify(g.items)));
  })();
}

export function saveProjects(projects: Project[]) {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM projects").run();
    const ins = db.prepare(
      `INSERT INTO projects (sort, name, slug, description, stack, href, repo)
       VALUES (@sort, @name, @slug, @description, @stack, @href, @repo)`,
    );
    projects.forEach((p, i) =>
      ins.run({
        ...p,
        sort: i,
        stack: JSON.stringify(p.stack),
        href: p.href || null,
        repo: p.repo || null,
      }),
    );
  })();
}

export function saveEducation(entries: SchoolEntry[]) {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM education").run();
    const ins = db.prepare(
      `INSERT INTO education (sort, school, credential, period, detail)
       VALUES (@sort, @school, @credential, @period, @detail)`,
    );
    entries.forEach((e, i) =>
      ins.run({ ...e, sort: i, detail: e.detail || null }),
    );
  })();
}

/* -------------------------------------------------------------------------- */
/*  Tailored résumés — saved output of the job-tailoring tool (admin only).   */
/* -------------------------------------------------------------------------- */

export function saveTailoredResume(r: TailoredResumeRecord) {
  getDb()
    .prepare(
      `INSERT INTO tailored_resumes (id, created_at, label, job_description, summary, skills, experience, cover_letter, model, clarifications, report)
       VALUES (@id, @createdAt, @label, @jobDescription, @summary, @skills, @experience, @coverLetter, @model, @clarifications, @report)`,
    )
    .run({
      id: r.id,
      createdAt: r.createdAt,
      label: r.label,
      jobDescription: r.jobDescription,
      summary: r.summary,
      model: r.model,
      skills: JSON.stringify(r.skills),
      experience: JSON.stringify(r.experience),
      coverLetter: r.coverLetter ?? "",
      clarifications: r.clarifications ? JSON.stringify(r.clarifications) : null,
      report: r.report ? JSON.stringify(r.report) : null,
    });
}

export type TailoredResumeSummary = Pick<
  TailoredResumeRecord,
  "id" | "createdAt" | "label" | "model" | "editedAt"
> & { hasCoverLetter: boolean };

export type TailoredResumeEdit = Pick<
  TailoredResumeRecord,
  "label" | "summary" | "skills" | "experience" | "coverLetter"
>;

/** Save a hand edit of a tailored variant. Returns false if it no longer exists. */
export function updateTailoredResume(id: string, e: TailoredResumeEdit): boolean {
  const res = getDb()
    .prepare(
      `UPDATE tailored_resumes
         SET label = @label, summary = @summary, skills = @skills,
             experience = @experience, cover_letter = @coverLetter,
             edited_at = @editedAt
       WHERE id = @id`,
    )
    .run({
      id,
      label: e.label,
      summary: e.summary,
      skills: JSON.stringify(e.skills),
      experience: JSON.stringify(e.experience),
      coverLetter: e.coverLetter,
      editedAt: new Date().toISOString(),
    });
  return res.changes > 0;
}

/** Save a generated (or regenerated) cover letter without marking the record edited. */
export function saveCoverLetter(id: string, coverLetter: string): boolean {
  const res = getDb()
    .prepare("UPDATE tailored_resumes SET cover_letter = ? WHERE id = ?")
    .run(coverLetter, id);
  return res.changes > 0;
}

export function listTailoredResumes(): TailoredResumeSummary[] {
  const rows = getDb()
    .prepare(
      "SELECT id, created_at, label, model, edited_at, cover_letter FROM tailored_resumes ORDER BY created_at DESC",
    )
    .all() as Record<string, string>[];
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    label: r.label,
    model: r.model,
    editedAt: r.edited_at ?? undefined,
    hasCoverLetter: Boolean(r.cover_letter?.trim()),
  }));
}

export function getTailoredResume(id: string): TailoredResumeRecord | null {
  const r = getDb().prepare("SELECT * FROM tailored_resumes WHERE id = ?").get(id) as
    | Record<string, string>
    | undefined;
  if (!r) return null;
  const experience = j<Job[]>(r.experience).map((job) => ({
    ...job,
    highlights: normalizeHighlights(job.highlights),
  }));
  return {
    id: r.id,
    createdAt: r.created_at,
    label: r.label,
    jobDescription: r.job_description,
    summary: r.summary,
    skills: j<SkillGroup[]>(r.skills),
    experience,
    coverLetter: r.cover_letter ?? "",
    model: r.model,
    editedAt: r.edited_at ?? undefined,
    clarifications: r.clarifications ? j<Clarification[]>(r.clarifications) : undefined,
    report: r.report ? j<TailoringReport>(r.report) : undefined,
  };
}

export function deleteTailoredResume(id: string) {
  getDb().prepare("DELETE FROM tailored_resumes WHERE id = ?").run(id);
}

/* -------------------------------------------------------------------------- */
/*  Tailoring drafts — postings in progress, saved as you go (admin only).    */
/* -------------------------------------------------------------------------- */

export type { TailorDraftPatch } from "./tailorPlan";

function rowToDraft(r: Record<string, string | null>): TailorDraft {
  return {
    id: r.id!,
    createdAt: r.created_at!,
    updatedAt: r.updated_at!,
    label: r.label!,
    jobDescription: r.job_description!,
    requirements: r.requirements ? JSON.parse(r.requirements) : null,
    clarifications: JSON.parse(r.clarifications!),
    bank: JSON.parse(r.bank!),
    // SQLite returns this INTEGER column as a number; default on for old rows.
    includeCoverLetter: Number(r.cover_letter ?? 1) !== 0,
  };
}

export function getTailorDraft(id: string): TailorDraft | null {
  const r = getDb().prepare("SELECT * FROM tailor_drafts WHERE id = ?").get(id) as
    | Record<string, string | null>
    | undefined;
  return r ? rowToDraft(r) : null;
}

export function listTailorDrafts(): TailorDraft[] {
  return (
    getDb()
      .prepare("SELECT * FROM tailor_drafts ORDER BY updated_at DESC")
      .all() as Record<string, string | null>[]
  ).map(rowToDraft);
}

/**
 * Create or update a draft. Fields left undefined in the patch are kept as
 * they are, so a save of just the posting text can never wipe out an
 * analysis that the server stored a moment earlier.
 */
export function saveTailorDraft(id: string, patch: TailorDraftPatch): TailorDraft {
  const db = getDb();
  return db.transaction(() => {
    const now = new Date().toISOString();
    const cur: TailorDraft = getTailorDraft(id) ?? {
      id,
      createdAt: now,
      updatedAt: now,
      label: "",
      jobDescription: "",
      requirements: null,
      clarifications: [],
      bank: [],
      includeCoverLetter: true,
    };
    const next = mergeDraft(cur, patch, now);
    db.prepare(
      `INSERT INTO tailor_drafts (id, created_at, updated_at, label, job_description, requirements, clarifications, bank, cover_letter)
       VALUES (@id, @createdAt, @updatedAt, @label, @jobDescription, @requirements, @clarifications, @bank, @coverLetter)
       ON CONFLICT(id) DO UPDATE SET
         updated_at = excluded.updated_at, label = excluded.label,
         job_description = excluded.job_description, requirements = excluded.requirements,
         clarifications = excluded.clarifications, bank = excluded.bank,
         cover_letter = excluded.cover_letter`,
    ).run({
      ...next,
      requirements: next.requirements ? JSON.stringify(next.requirements) : null,
      clarifications: JSON.stringify(next.clarifications),
      bank: JSON.stringify(next.bank),
      coverLetter: next.includeCoverLetter ? 1 : 0,
    });
    return next;
  })();
}

export function deleteTailorDraft(id: string) {
  getDb().prepare("DELETE FROM tailor_drafts WHERE id = ?").run(id);
}
