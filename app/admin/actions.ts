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
  updateTailoredResume,
  saveCoverLetter,
  deleteTailoredResume,
  getTailoredResume,
  type TailoredResumeEdit,
} from "@/lib/resume";
import { generateTailoredResume, generateCoverLetter } from "@/lib/tailor";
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

export interface GenerateTailoredResult {
  ok: boolean;
  id?: string;
  error?: string;
  /** Set when the résumé saved but the cover letter could not be generated. */
  coverLetterError?: string;
  hasCoverLetter?: boolean;
}

export async function generateTailoredResumeAction(
  jobDescription: string,
  label: string,
  includeCoverLetter = true,
): Promise<GenerateTailoredResult> {
  try {
    await guard();
    if (!jobDescription.trim()) {
      return { ok: false, error: "Paste the job description first." };
    }
    const data = getResumeData();
    const [resumeSettled, letterSettled] = await Promise.allSettled([
      generateTailoredResume(data, jobDescription),
      includeCoverLetter
        ? generateCoverLetter(data, jobDescription)
        : Promise.resolve(null),
    ]);
    if (resumeSettled.status === "rejected") {
      throw resumeSettled.reason;
    }
    const result = resumeSettled.value;
    let coverLetter = "";
    let coverLetterError: string | undefined;
    if (includeCoverLetter) {
      if (letterSettled.status === "fulfilled" && letterSettled.value) {
        coverLetter = letterSettled.value.coverLetter;
      } else if (letterSettled.status === "rejected") {
        coverLetterError = (letterSettled.reason as Error).message;
      }
    }
    const id = randomUUID();
    saveTailoredResume({
      id,
      createdAt: new Date().toISOString(),
      label: label.trim() || "Untitled",
      jobDescription,
      coverLetter,
      ...result,
    });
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
    const result = await generateCoverLetter(data, record.jobDescription);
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
