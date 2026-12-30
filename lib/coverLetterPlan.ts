import type { ResumeData } from "./data";
import type { Clarification } from "./tailorPlan";

/**
 * Pure prompt-building and response-parsing for cover letters generated
 * alongside a tailored résumé. No network calls, no secrets, no "server-only"
 * guard — same split as tailorPlan.ts so this can be unit-tested.
 *
 * Unlike résumé tailoring, a cover letter is newly written prose. The safety
 * model is prompt-side: the model is given the candidate's real fact sheet
 * (plus any answers they gave to the tailoring step's clarifying questions)
 * and told never to invent companies, titles, dates, numbers, or skills.
 * parseCoverLetter only checks that the model returned usable letter text;
 * it cannot reconcile sentences against existing highlight strings the way
 * applyPlan does for the résumé.
 */

export interface CoverLetterPlan {
  letter: string;
}

/** Structured-outputs schema for the cover letter response. */
export const COVER_LETTER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["letter"],
  properties: {
    letter: { type: "string" },
  },
} as const;

export function buildCoverLetterPrompt(
  data: ResumeData,
  jobDescription: string,
  clarifications: Clarification[] = [],
): string {
  const qa = clarifications
    .filter((c) => c.answer.trim())
    .map((c) => ({
      about_job: c.company ? `${c.company} — ${c.role}` : "(general)",
      question: c.question,
      answer: c.answer.trim(),
    }));

  const factSheet = {
    profile: {
      name: data.profile.name,
      title: data.profile.title,
      tagline: data.profile.tagline,
      location: data.profile.location,
      email: data.profile.email,
      about: data.profile.about,
    },
    skills: data.skills,
    experience: data.experience.map((j) => ({
      company: j.company,
      role: j.role,
      period: j.period,
      location: j.location,
      summary: j.summary,
      stack: j.stack,
      highlights: j.highlights.map(
        (h) => `${h.category ? `(${h.category}) ` : ""}${h.text}`,
      ),
    })),
    projects: data.projects.map((p) => ({
      name: p.name,
      description: p.description,
      stack: p.stack,
    })),
    education: data.education,
  };

  return `You are writing a cover letter for a software engineer applying to a specific job. Work ONLY from the facts given below — the fact sheet and the candidate's own answers — never invent companies, titles, dates, numbers, outcomes, skills, or a hiring manager's name that is not present in the fact sheet, the answers, or the job posting.

JOB POSTING:
"""
${jobDescription}
"""

CANDIDATE FACT SHEET (JSON):
${JSON.stringify(factSheet, null, 2)}

CANDIDATE'S ANSWERS TO CLARIFYING QUESTIONS (JSON):
${qa.length ? JSON.stringify(qa, null, 2) : "(none)"}
These answers are the candidate's own words and count as facts, just like the fact sheet. An answer of "no" (or similar) means the candidate lacks that experience — never imply otherwise.

Return ONLY valid JSON (no markdown fences, no commentary) matching exactly this shape:
{
  "letter": string
}

Rules:
- "letter" is the full cover letter body the candidate would send: greeting, 3–4 short paragraphs, and a sign-off that includes the candidate's name from the fact sheet.
- Do NOT include a date, letterhead, postal addresses, or the candidate's contact details — those are added when the letter is displayed and printed.
- Address the letter to the hiring manager by name only if that name appears in the job posting; otherwise use "Dear Hiring Manager,".
- Open with the specific role (and company, if the posting names one) and why this candidate is a fit, using only facts from the sheet.
- In the body, connect 2–3 of the candidate's most relevant real achievements (from the fact sheet or their answers) to what the posting actually asks for. Prefer recent experience. You may mention a project or education item if it is genuinely relevant.
- Close with a short, confident request to talk — no clichés, no invented enthusiasm about products or missions that the posting does not mention.
- Keep it to one page: roughly 250–400 words. Professional, specific, and plain-spoken.
- If the posting names a company, you may use that company name. Do not invent a company, team, or product that appears in neither the posting nor the fact sheet.`;
}

export function parseCoverLetter(raw: string): CoverLetterPlan {
  const cleaned = raw
    .trim()
    .replace(/^```(json)?/i, "")
    .replace(/```$/, "")
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Model did not return valid JSON for the cover letter.");
  }
  const p = parsed as Partial<CoverLetterPlan>;
  if (typeof p.letter !== "string") {
    throw new Error("Malformed cover letter response from model.");
  }
  const letter = p.letter.trim();
  if (!letter) {
    throw new Error("Model returned an empty cover letter.");
  }
  return { letter };
}
