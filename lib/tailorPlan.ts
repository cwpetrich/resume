import type { ResumeData, Job, SkillGroup } from "./data";

/**
 * Pure planning/reconciliation logic for job-application tailoring — no
 * network calls, no secrets, no "server-only" guard, so it's safely testable
 * and importable from a plain Node test runner.
 *
 * Safety model: the LLM is only ever allowed to (a) reorder skill groups,
 * (b) select/reorder which of a job's EXISTING highlight strings to show, and
 * (c) write one tailored summary paragraph from the provided facts. Jobs
 * always stay in the master résumé's reverse-chronological order — recruiters
 * and ATS parsers expect that, and a shuffled history reads as evasive. It never gets to write new highlight text, change a
 * company/role/period/stack, or add skill items — `applyPlan` below
 * reconciles its output against the real data and drops/falls-back anything
 * that doesn't resolve to something that actually exists.
 */

export interface LlmPlan {
  summary: string;
  skills_order: string[];
  roles: { company: string; role: string; highlight_order: number[] }[];
}

export function buildPrompt(data: ResumeData, jobDescription: string): string {
  const factSheet = {
    profile: { tagline: data.profile.tagline, about: data.profile.about },
    skills: data.skills,
    experience: data.experience.map((j, i) => ({
      index: i,
      company: j.company,
      role: j.role,
      period: j.period,
      location: j.location,
      summary: j.summary,
      stack: j.stack,
      highlights: j.highlights.map(
        (h, hi) => `[${hi}]${h.category ? ` (${h.category})` : ""} ${h.text}`,
      ),
    })),
  };

  return `You are tailoring a software engineer's résumé to a specific job posting. Work ONLY from the facts given below — never invent companies, titles, dates, numbers, outcomes, or skills that are not present in the fact sheet. Your job is to select, reorder, and emphasize — not to fabricate.

JOB POSTING:
"""
${jobDescription}
"""

CANDIDATE FACT SHEET (JSON):
${JSON.stringify(factSheet, null, 2)}

Return ONLY valid JSON (no markdown fences, no commentary) matching exactly this shape:
{
  "summary": string,
  "skills_order": string[],
  "roles": [
    { "company": string, "role": string, "highlight_order": number[] }
  ]
}

Rules:
- "summary": 3-5 sentences highlighting the candidate's most relevant recent (last few years first) experience for THIS posting, built only from facts above.
- "skills_order": the skill-group "label" values above, reordered most-relevant-to-this-posting first. Only use labels that appear above.
- "roles": include every experience entry above exactly once, in the same order as the fact sheet (the résumé always lists jobs newest-first; do not reorder them). "company" and "role" must exactly match a pair from the fact sheet.
- "highlight_order": the bracketed indices for that job's highlights, reordered/selected to foreground what matters for this posting. You may drop irrelevant indices, but every number must be one that was shown for that job — do not invent new ones or renumber. Each highlight is optionally tagged with a category in parentheses (scope, achievement, metric, challenge, leadership, collaboration) — use that to match what the posting is actually asking for (e.g. favor "leadership" highlights for a posting emphasizing mentorship, "metric" highlights for one emphasizing impact).`;
}

export function parsePlan(raw: string): LlmPlan {
  const cleaned = raw
    .trim()
    .replace(/^```(json)?/i, "")
    .replace(/```$/, "")
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Model did not return valid JSON for the tailoring plan.");
  }
  const p = parsed as Partial<LlmPlan>;
  if (
    typeof p.summary !== "string" ||
    !Array.isArray(p.skills_order) ||
    !Array.isArray(p.roles)
  ) {
    throw new Error("Malformed tailoring response from model.");
  }
  return p as LlmPlan;
}

const jobKey = (company: string, role: string) => `${company}::${role}`;

/**
 * Sort a saved tailored variant's jobs into the master résumé's order. Used
 * when rendering records generated before job order was pinned to the master
 * order. Jobs no longer in the master data keep their relative order at the end.
 */
export function sortJobsLikeMaster(master: Job[], jobs: Job[]): Job[] {
  const rank = new Map(master.map((j, i) => [jobKey(j.company, j.role), i]));
  const r = (j: Job) => rank.get(jobKey(j.company, j.role)) ?? Infinity;
  return jobs
    .map((j, i) => ({ j, i }))
    .sort((a, b) => r(a.j) - r(b.j) || a.i - b.i)
    .map(({ j }) => j);
}

/** Reconcile the model's plan against the real data: reorder/select only. */
export function applyPlan(
  data: ResumeData,
  plan: LlmPlan,
): { summary: string; skills: SkillGroup[]; experience: Job[] } {
  // Skills: reorder existing groups by label; items are always the real ones.
  const skillByLabel = new Map(data.skills.map((g) => [g.label, g]));
  const seenLabels = new Set<string>();
  const skills: SkillGroup[] = [];
  for (const label of plan.skills_order ?? []) {
    const g = skillByLabel.get(label);
    if (g && !seenLabels.has(label)) {
      skills.push(g);
      seenLabels.add(label);
    }
  }
  for (const g of data.skills) {
    if (!seenLabels.has(g.label)) {
      skills.push(g);
      seenLabels.add(g.label);
    }
  }

  // Experience: always in the master (reverse-chronological) order; the plan
  // only selects/reorders each job's highlights, by validated index only.
  const highlightOrder = new Map<string, unknown>();
  for (const r of plan.roles ?? []) {
    const key = jobKey(r?.company, r?.role);
    if (!highlightOrder.has(key)) highlightOrder.set(key, r?.highlight_order);
  }
  // Every real job appears, even one the model dropped or mismatched.
  const experience: Job[] = data.experience.map((job) => {
    const order = highlightOrder.get(jobKey(job.company, job.role));
    const validIdx = Array.isArray(order)
      ? order.filter(
          (i): i is number =>
            Number.isInteger(i) && i >= 0 && i < job.highlights.length,
        )
      : [];
    const dedupedIdx = Array.from(new Set(validIdx));
    const highlights =
      dedupedIdx.length > 0 ? dedupedIdx.map((i) => job.highlights[i]) : job.highlights;
    return { ...job, highlights };
  });

  const summary = (plan.summary ?? "").trim() || data.profile.tagline;
  return { summary, skills, experience };
}
