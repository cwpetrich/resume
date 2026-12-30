"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { endSession, requireSession } from "@/lib/auth";
import {
  saveProfile,
  saveSocials,
  saveExperience,
  saveSkills,
  saveProjects,
  saveEducation,
  getResumeData,
  saveTailoredResume,
  saveTailorDraft,
  deleteTailorDraft,
  type TailorDraftPatch,
  updateTailoredResume,
  saveCoverLetter,
  deleteTailoredResume,
  getTailoredResume,
  type TailoredResumeEdit,
} from "@/lib/resume";
import {
  analyzeJobPosting,
  generateTailoredResume,
  generateCoverLetter,
} from "@/lib/tailor";
import {
  toClarifications,
  type Clarification,
  type Requirement,
} from "@/lib/tailorPlan";
import type {
  Profile,
  SocialLink,
  Job,
  SkillGroup,
  Project,
  SchoolEntry,
} from "@/lib/data";

export interface SaveResult {
  ok: boolean;
  error?: string;
}

/** Re-render the public page and the admin page after any write. */
function revalidate() {
  revalidatePath("/");
  revalidatePath("/admin");
}

async function guard() {
  await requireSession();
}

export async function saveProfileAction(profile: Profile): Promise<SaveResult> {
  try {
    await guard();
    saveProfile(profile);
    revalidate();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveSocialsAction(
  socials: SocialLink[],
): Promise<SaveResult> {
  try {
    await guard();
    saveSocials(socials);
    revalidate();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveExperienceAction(jobs: Job[]): Promise<SaveResult> {
  try {
    await guard();
    saveExperience(jobs);
    revalidate();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveSkillsAction(
  groups: SkillGroup[],
): Promise<SaveResult> {
  try {
    await guard();
    saveSkills(groups);
    revalidate();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveProjectsAction(
  projects: Project[],
): Promise<SaveResult> {
  try {
    await guard();
    saveProjects(projects);
    revalidate();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveEducationAction(
  entries: SchoolEntry[],
): Promise<SaveResult> {
  try {
    await guard();
    saveEducation(entries);
    revalidate();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function logoutAction() {
  endSession();
  redirect("/login");
}

/* -------------------------------------------------------------------------- */
/*  Job-application tailoring                                                 */
/* -------------------------------------------------------------------------- */

export interface AnalyzeResult {
  ok: boolean;
  requirements?: Requirement[];
  clarifications?: Clarification[];
  error?: string;
}

/**
 * Step 1: what the posting needs, how well the résumé covers it, and
 * questions. With a `draftId`, the result is also written to that draft on
 * the server, so it survives even if the page is closed mid-analysis.
 */
export async function analyzeJobPostingAction(
  jobDescription: string,
  draftId?: string,
  label?: string,
): Promise<AnalyzeResult> {
  try {
    await guard();
    if (!jobDescription.trim()) {
      return { ok: false, error: "Paste the job description first." };
    }
    const analysis = await analyzeJobPosting(getResumeData(), jobDescription);
    const requirements = analysis.requirements;
    const clarifications = toClarifications(analysis);
    if (draftId) {
      saveTailorDraft(draftId, { label, jobDescription, requirements, clarifications, bank: [] });
    }
    return { ok: true, requirements, clarifications };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export interface GenerateTailoredResult {
  ok: boolean;
  id?: string;
  error?: string;
  /** Set when the résumé saved but the cover letter could not be generated. */
  coverLetterError?: string;
  hasCoverLetter?: boolean;
}

/**
 * Step 2: generate and save the tailored résumé. `saveToBank` lists the ids of
 * answered, job-specific clarifications to also keep as fact-bank highlights
 * on that job (not shown on the generic résumé) so future postings can use them.
 */
export async function generateTailoredResumeAction(
  jobDescription: string,
  label: string,
  clarifications: Clarification[] = [],
  saveToBank: string[] = [],
  draftId?: string,
  includeCoverLetter = true,
): Promise<GenerateTailoredResult> {
  try {
    await guard();
    if (!jobDescription.trim()) {
      return { ok: false, error: "Paste the job description first." };
    }
    const data = getResumeData();
    const qa = clarifications.map((c) => ({ ...c, answer: (c.answer ?? "").trim() }));
    const [resumeSettled, letterSettled] = await Promise.allSettled([
      generateTailoredResume(data, jobDescription, qa),
      includeCoverLetter
        ? generateCoverLetter(data, jobDescription, qa)
        : Promise.resolve(null),
    ]);
    if (resumeSettled.status === "rejected") {
      throw resumeSettled.reason;
    }
    const { answerFacts, ...result } = resumeSettled.value;
    let coverLetter = "";
    let coverLetterError: string | undefined;
    if (includeCoverLetter) {
      if (letterSettled.status === "fulfilled" && letterSettled.value) {
        coverLetter = letterSettled.value.coverLetter;
      } else if (letterSettled.status === "rejected") {
        coverLetterError = (letterSettled.reason as Error).message;
      }
    }

    // Fact bank: save the cleaned-up version of each answer you ticked. If an
    // answer couldn't be cleaned up without changing its facts (or says you
    // lack the experience), nothing is saved for it.
    const wanted = answerFacts.filter((f) => saveToBank.includes(f.answerId));
    const banked: { company: string; role: string; text: string }[] = [];
    const jobs = data.experience.map((jb) => {
      const add = wanted
        .filter((f) => f.company === jb.company && f.role === jb.role)
        .map((f) => f.highlight)
        .filter((h) => !jb.highlights.some((x) => x.text === h.text));
      add.forEach((h) => banked.push({ company: jb.company, role: jb.role, text: h.text }));
      return add.length ? { ...jb, highlights: [...jb.highlights, ...add] } : jb;
    });
    const skipped = saveToBank.filter(
      (qid) => qa.some((c) => c.id === qid && c.answer) && !wanted.some((f) => f.answerId === qid),
    );
    if (skipped.length) {
      result.report.warnings.push(
        `${skipped.length} answer(s) you asked to save weren't added to the fact bank (no usable fact to save). Add them by hand in Experience if they belong there.`,
      );
    }
    if (banked.length) result.report.banked = banked;

    const id = randomUUID();
    saveTailoredResume({
      id,
      createdAt: new Date().toISOString(),
      label: label.trim() || "Untitled",
      jobDescription,
      coverLetter,
      clarifications: qa,
      ...result,
    });
    if (banked.length) saveExperience(jobs);
    if (draftId) deleteTailorDraft(draftId); // done — it's a saved version now

    revalidate();
    return {
      ok: true,
      id,
      hasCoverLetter: Boolean(coverLetter),
      coverLetterError,
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export interface GenerateCoverLetterResult {
  ok: boolean;
  coverLetter?: string;
  error?: string;
}

/** Generate (or regenerate) a cover letter for an already-saved tailored résumé. */
export async function generateCoverLetterAction(
  id: string,
): Promise<GenerateCoverLetterResult> {
  try {
    await guard();
    const record = getTailoredResume(id);
    if (!record) {
      return { ok: false, error: "That tailored résumé no longer exists." };
    }
    const data = getResumeData();
    // Reuse the answers given when this version was tailored.
    const result = await generateCoverLetter(
      data,
      record.jobDescription,
      record.clarifications ?? [],
    );
    if (!saveCoverLetter(id, result.coverLetter)) {
      return { ok: false, error: "That tailored résumé no longer exists." };
    }
    revalidate();
    revalidatePath(`/admin/tailored/${id}`);
    return { ok: true, coverLetter: result.coverLetter };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Autosave a posting in progress. Undefined fields are left unchanged. */
export async function saveTailorDraftAction(
  id: string,
  patch: TailorDraftPatch,
): Promise<SaveResult> {
  try {
    await guard();
    saveTailorDraft(id, patch);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function deleteTailorDraftAction(id: string): Promise<SaveResult> {
  try {
    await guard();
    deleteTailorDraft(id);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Save a hand edit (label, summary, skills, experience, cover letter) of a tailored variant. */
export async function updateTailoredResumeAction(
  id: string,
  edit: TailoredResumeEdit,
): Promise<SaveResult> {
  try {
    await guard();
    const clean: TailoredResumeEdit = {
      label: edit.label.trim() || "Untitled",
      summary: edit.summary.trim(),
      skills: edit.skills
        .map((g) => ({
          label: g.label.trim(),
          items: g.items.map((i) => i.trim()).filter(Boolean),
        }))
        .filter((g) => g.label || g.items.length),
      experience: edit.experience.map((jb) => ({
        ...jb,
        highlights: jb.highlights
          .map((h) => ({ ...h, text: h.text.trim() }))
          .filter((h) => h.text),
        stack: jb.stack.map((s) => s.trim()).filter(Boolean),
      })),
      coverLetter: edit.coverLetter.trim(),
    };
    if (!updateTailoredResume(id, clean)) {
      return { ok: false, error: "That tailored résumé no longer exists." };
    }
    revalidate();
    revalidatePath(`/admin/tailored/${id}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function deleteTailoredResumeAction(id: string): Promise<SaveResult> {
  try {
    await guard();
    deleteTailoredResume(id);
    revalidate();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
