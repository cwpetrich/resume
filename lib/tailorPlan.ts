import type {
  ResumeData,
  Job,
  Highlight,
  HighlightCategory,
  SkillGroup,
  TailorDraft,
} from "./data";

/**
 * Pure planning/reconciliation logic for job-application tailoring — no
 * network calls, no secrets, no "server-only" guard, so it's safely testable
 * and importable from a plain Node test runner.
 *
 * Tailoring is two LLM steps with the candidate in the loop:
 *
 *  1. ANALYZE — pull the posting's key requirements, rate how well the real
 *     résumé covers each, and ask the candidate targeted questions where
 *     coverage is thin or vague. Answers are the candidate's own words.
 *  2. GENERATE — reword bullets toward the posting's language, add bullets
 *     backed by answers, reorder skills, write a summary, report coverage.
 *
 * Safety model: the model may REWORD, but every fact must trace back to the
 * master résumé or a clarification answer. `applyPlan` enforces that in code:
 *   - jobs, companies, titles, dates, stacks are never changed or invented;
 *   - a bullet must cite a real source highlight index and/or a real,
 *     non-empty answer; anything else is dropped;
 *   - `unsupportedClaims` rejects a bullet that contains a number or a
 *     proper-noun/technical term absent from its source material, and the
 *     original bullet is kept instead (reported back as a "reverted" entry);
 *   - skill items can only be reordered, or added when an answer names them.
 * The check is deliberately conservative: a false positive just keeps your
 * original wording; a false negative would put an unearned claim on a résumé.
 */

/* -------------------------------------------------------------------------- */
/*  Shared types                                                              */
/* -------------------------------------------------------------------------- */

/** One question asked in the analysis step, plus the candidate's answer. */
export interface Clarification {
  id: string;
  question: string;
  /** The requirement(s) from the posting this question is about. */
  requirement: string;
  /** The job this question is about, exactly as in the master résumé, or null. */
  company: string | null;
  role: string | null;
  /** The candidate's own words. Empty string = skipped. */
  answer: string;
}

export type CoverageStatus = "covered" | "partial" | "gap";

export interface TailoringReport {
  coverage: { requirement: string; status: CoverageStatus; note: string }[];
  /** Bullets the fact check rejected. `kept` is what was used instead (null = dropped). */
  reverted: {
    company: string;
    role: string;
    attempted: string;
    reason: string;
    kept: string | null;
  }[];
  warnings: string[];
  /** Cleaned-up answers saved to a job's fact bank during this generation. */
  banked?: { company: string; role: string; text: string }[];
}

/** A clarification answer rewritten as a résumé-style fact for the fact bank. */
export interface AnswerFact {
  answerId: string;
  company: string;
  role: string;
  highlight: Highlight;
}

const CATEGORIES: HighlightCategory[] = [
  "scope",
  "achievement",
  "metric",
  "challenge",
  "leadership",
  "collaboration",
];

/* -------------------------------------------------------------------------- */
/*  Fact sheet                                                                */
/* -------------------------------------------------------------------------- */

function factSheet(data: ResumeData) {
  return {
    profile: { tagline: data.profile.tagline, about: data.profile.about },
    skills: data.skills,
    experience: data.experience.map((j) => ({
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
}

/* -------------------------------------------------------------------------- */
/*  Step 1: analysis + clarifying questions                                   */
/* -------------------------------------------------------------------------- */

export interface Requirement {
  id: string;
  text: string;
  importance: "required" | "preferred";
  coverage: "strong" | "partial" | "none";
  evidence: string;
}

export interface AnalysisQuestion {
  id: string;
  requirement_ids: string[];
  question: string;
  company: string | null;
  role: string | null;
}

export interface JobAnalysis {
  requirements: Requirement[];
  questions: AnalysisQuestion[];
}

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };

export const ANALYSIS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["requirements", "questions"],
  properties: {
    requirements: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "text", "importance", "coverage", "evidence"],
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          importance: { type: "string", enum: ["required", "preferred"] },
          coverage: { type: "string", enum: ["strong", "partial", "none"] },
          evidence: { type: "string" },
        },
      },
    },
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "requirement_ids", "question", "company", "role"],
        properties: {
          id: { type: "string" },
          requirement_ids: { type: "array", items: { type: "string" } },
          question: { type: "string" },
          company: nullableString,
          role: nullableString,
        },
      },
    },
  },
} as const;

export function buildAnalysisPrompt(data: ResumeData, jobDescription: string): string {
  return `You are helping a software engineer tailor their résumé to a job posting — honestly. Before anything is rewritten, identify what the posting needs, check what the résumé actually supports, and ask the candidate questions that would let them truthfully claim more.

JOB POSTING:
"""
${jobDescription}
"""

CANDIDATE FACT SHEET (JSON):
${JSON.stringify(factSheet(data), null, 2)}

Return JSON with:

"requirements": the 5-10 most important things the posting asks for (skills, tools, experience, responsibilities), most important first. Give each an id ("r1", "r2", …).
- "importance": "required" if the posting treats it as a must-have, else "preferred".
- "coverage": judged strictly from the fact sheet — "strong" (clearly demonstrated), "partial" (related or implied but not explicit), or "none".
- "evidence": the company and a few words from the highlight that supports it, or "" if none.

"questions": at most 8 questions for the candidate, most valuable first. Give each an id ("q1", "q2", …).
- Ask where coverage is partial or none, or where a strong match lacks specifics the posting cares about (scale, measurable results, the posting's exact tools).
- Each question must be concrete and answerable with facts, e.g. "Have you used Kubernetes in production? If so, at which job, and what did you run on it?"
- Be neutral, not leading: make it easy to answer "no". Never assume the candidate has the experience.
- Do not ask about anything the fact sheet already answers clearly.
- If the question is about one specific job, set "company" and "role" to exactly match a pair from the fact sheet; otherwise set both to null.
- "requirement_ids": the requirement ids it relates to.
- Never ask about salary, age, health, family, nationality, or other personal or protected characteristics.`;
}

export function parseAnalysis(raw: string, data: ResumeData): JobAnalysis {
  const p = parseJson(raw) as Partial<JobAnalysis>;
  if (!Array.isArray(p.requirements) || !Array.isArray(p.questions)) {
    throw new Error("Malformed analysis response from model.");
  }
  const jobs = new Set(data.experience.map((j) => jobKey(j.company, j.role)));
  const requirements = p.requirements.filter(
    (r): r is Requirement => !!r && typeof r.id === "string" && typeof r.text === "string",
  );
  const questions = p.questions
    .filter(
      (q): q is AnalysisQuestion =>
        !!q && typeof q.id === "string" && typeof q.question === "string" && !!q.question.trim(),
    )
    .map((q) => {
      // A job reference that doesn't match a real job is dropped, not trusted.
      const real = q.company && q.role && jobs.has(jobKey(q.company, q.role));
      return {
        ...q,
        requirement_ids: Array.isArray(q.requirement_ids) ? q.requirement_ids : [],
        company: real ? q.company : null,
        role: real ? q.role : null,
      };
    });
  return { requirements, questions };
}

/** Turn analysis questions into clarifications awaiting answers. */
export function toClarifications(analysis: JobAnalysis): Clarification[] {
  const reqText = new Map(analysis.requirements.map((r) => [r.id, r.text]));
  return analysis.questions.map((q) => ({
    id: q.id,
    question: q.question,
    requirement: q.requirement_ids
      .map((id) => reqText.get(id))
      .filter(Boolean)
      .join("; "),
    company: q.company,
    role: q.role,
    answer: "",
  }));
}

/* -------------------------------------------------------------------------- */
/*  Step 2: generation plan                                                   */
/* -------------------------------------------------------------------------- */

export interface PlanHighlight {
  /** Index of the master highlight this rewrites, or null for a new bullet. */
  source_index: number | null;
  /** Clarification id whose answer this bullet draws on, or null. */
  answer_id: string | null;
  text: string;
}

export interface LlmPlan {
  summary: string;
  skills: { label: string; items: string[] }[];
  added_skills: { label: string; item: string; answer_id: string }[];
  roles: { company: string; role: string; highlights: PlanHighlight[] }[];
  coverage: { requirement: string; status: CoverageStatus; note: string }[];
  answer_facts: { answer_id: string; text: string; category: HighlightCategory | null }[];
}

export const PLAN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "skills", "added_skills", "roles", "coverage", "answer_facts"],
  properties: {
    summary: { type: "string" },
    skills: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "items"],
        properties: {
          label: { type: "string" },
          items: { type: "array", items: { type: "string" } },
        },
      },
    },
    added_skills: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "item", "answer_id"],
        properties: {
          label: { type: "string" },
          item: { type: "string" },
          answer_id: { type: "string" },
        },
      },
    },
    roles: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["company", "role", "highlights"],
        properties: {
          company: { type: "string" },
          role: { type: "string" },
          highlights: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["source_index", "answer_id", "text"],
              properties: {
                source_index: { anyOf: [{ type: "integer" }, { type: "null" }] },
                answer_id: nullableString,
                text: { type: "string" },
              },
            },
          },
        },
      },
    },
    answer_facts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["answer_id", "text", "category"],
        properties: {
          answer_id: { type: "string" },
          text: { type: "string" },
          category: { anyOf: [{ type: "string", enum: CATEGORIES }, { type: "null" }] },
        },
      },
    },
    coverage: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["requirement", "status", "note"],
        properties: {
          requirement: { type: "string" },
          status: { type: "string", enum: ["covered", "partial", "gap"] },
          note: { type: "string" },
        },
      },
    },
  },
} as const;

const answered = (cs: Clarification[]) => cs.filter((c) => c.answer.trim());

export function buildPrompt(
  data: ResumeData,
  jobDescription: string,
  clarifications: Clarification[] = [],
): string {
  const qa = answered(clarifications).map((c) => ({
    answer_id: c.id,
    about_job: c.company ? `${c.company} — ${c.role}` : "(general)",
    question: c.question,
    answer: c.answer.trim(),
  }));

  return `You are tailoring a software engineer's résumé to a specific job posting. Work ONLY from the facts below — the fact sheet and the candidate's own answers. Never invent companies, titles, dates, numbers, outcomes, tools, team sizes, or skills.

JOB POSTING:
"""
${jobDescription}
"""

CANDIDATE FACT SHEET (JSON):
${JSON.stringify(factSheet(data), null, 2)}

CANDIDATE'S ANSWERS TO CLARIFYING QUESTIONS (JSON):
${qa.length ? JSON.stringify(qa, null, 2) : "(none)"}
These answers are the candidate's own words and count as facts. An answer of "no" (or similar) means the candidate lacks that experience — never imply otherwise.

Return JSON with:

"summary": 3-5 sentences on the candidate's most relevant recent experience for THIS posting. Use the posting's own terminology where it truthfully describes the candidate's experience. Do not claim anything the facts don't support.

"skills": every skill group above, by its exact "label", most relevant to this posting first. "items" are that group's existing items, reordered most relevant first — do not rename, add, or remove items here.

"added_skills": skills to add because an answer explicitly confirms the candidate has them. "label" must be an existing group label, "item" a short skill name that appears in the answer, "answer_id" that answer. Use [] if none.

"roles": every job above exactly once, in the same order (newest first; do not reorder). "company" and "role" must exactly match the fact sheet. "highlights" are the bullets to show for that job, most relevant first:
- To rewrite an existing bullet, set "source_index" to its bracketed index and "text" to the new wording. Reword to foreground what the posting asks for and to use the posting's exact terms (tools, practices, responsibilities) wherever they truthfully describe the same work. Keep every fact; add none. Keeping the original wording is fine.
- To fold in details from an answer, also set "answer_id". To add a new bullet built only from an answer, set "source_index" to null and "answer_id" to that answer, and use only facts from that answer.
- Never add a number, metric, tool, technology, product, or company name that isn't in that bullet's source text, that job's stack/summary, or the cited answer. An automatic check rejects bullets that do, and the original wording is used instead.
- Drop bullets irrelevant to this posting. Aim for about 3-6 bullets for recent roles and fewer for older ones. Keep each to one or two lines, starting with a strong verb.

"answer_facts": for each answer about a specific job that describes real experience, rewrite it as one polished résumé bullet to keep in that job's fact bank for future applications. Fix grammar, drop filler and hedging, start with a strong verb, and keep it to one or two lines. Keep every concrete fact (tools, numbers, scale, results) exactly as stated, and add nothing. Use neutral wording, not tailored to this posting, so it can be reused. "category" is the best fit of scope, achievement, metric, challenge, leadership, collaboration, or null. Leave out answers that say the candidate lacks the experience, and general answers not about a specific job.

"coverage": for each of the posting's most important requirements (5-10), the status after tailoring — "covered", "partial", or "gap" — and a short "note" naming which job/bullet addresses it, or for a gap, how the candidate might address it honestly (e.g. cover letter, adjacent experience).`;
}

/* -------------------------------------------------------------------------- */
/*  Parsing                                                                   */
/* -------------------------------------------------------------------------- */

function parseJson(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(json)?/i, "")
    .replace(/```$/, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new Error("Model did not return valid JSON for the tailoring plan.");
  }
}

export function parsePlan(raw: string): LlmPlan {
  const p = parseJson(raw) as Partial<LlmPlan>;
  if (typeof p.summary !== "string" || !Array.isArray(p.skills) || !Array.isArray(p.roles)) {
    throw new Error("Malformed tailoring response from model.");
  }
  return {
    summary: p.summary,
    skills: p.skills,
    added_skills: Array.isArray(p.added_skills) ? p.added_skills : [],
    roles: p.roles,
    coverage: Array.isArray(p.coverage) ? p.coverage : [],
    answer_facts: Array.isArray(p.answer_facts) ? p.answer_facts : [],
  };
}

/* -------------------------------------------------------------------------- */
/*  Fact check                                                                */
/* -------------------------------------------------------------------------- */

/** Digit runs, with thousands separators removed: "$1,200" → "1200", "3.5x" → "3.5". */
function numbersIn(s: string): string[] {
  return (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, "").replace(/\.$/, ""));
}

// Latin letters incl. accented (the tsconfig target predates the regex /u flag).
const stripToken = (t: string) =>
  t
    .replace(/^[^A-Za-z\u00C0-\u024F0-9.#+]+/, "")
    .replace(/[^A-Za-z\u00C0-\u024F0-9#+]+$/, "")
    .replace(/['’]s$/i, "");

function tokensIn(s: string): string[] {
  return s.split(/[\s,;()"“”]+/).map(stripToken).filter(Boolean);
}

/**
 * Tokens that name something specific — a tool, product, company, or acronym:
 * any capital letter (except a sentence-initial word), or tech punctuation
 * like C#, C++, Node.js. Ordinary lowercase words are free to change.
 */
function notableTerms(s: string): string[] {
  const out: string[] = [];
  const words = s.split(/\s+/);
  let sentenceStart = true;
  for (const w of words) {
    const t = stripToken(w);
    if (t) {
      const hasUpper = /[A-Z\u00C0-\u00DE]/.test(t);
      const isOnlyInitialCap = /^[A-Z\u00C0-\u00DE][a-z\u00DF-\u00FF'’-]*$/.test(t);
      const techPunct = /[#+]|[A-Za-z]\.[A-Za-z]/.test(t);
      if (techPunct || (hasUpper && !(sentenceStart && isOnlyInitialCap))) out.push(t);
    }
    sentenceStart = /[.!?:]["”’)]*$/.test(w) || (sentenceStart && !t);
  }
  return out;
}

/**
 * Claims in `text` that `sources` don't support: numbers that don't appear in
 * `numberSource`, and notable terms that don't appear in `termSource`.
 * Returns human-readable reasons; empty means the text passes.
 */
export function unsupportedClaims(
  text: string,
  numberSource: string,
  termSource: string,
): string[] {
  const reasons: string[] = [];
  const nums = new Set(numbersIn(numberSource));
  for (const n of numbersIn(text)) {
    if (!nums.has(n)) reasons.push(`number "${n}" not in source`);
  }
  const vocab = new Set(tokensIn(termSource).map((t) => t.toLowerCase()));
  const lowerSource = termSource.toLowerCase();
  for (const term of notableTerms(text)) {
    const t = term.toLowerCase();
    const known =
      vocab.has(t) ||
      vocab.has(t.replace(/s$/, "")) ||
      vocab.has(`${t}s`) ||
      // multi-part terms like "CI/CD" or "Node.js" may be tokenized differently
      (/[/.\-#+]/.test(t) && lowerSource.includes(t));
    if (!known) reasons.push(`"${term}" not in source`);
  }
  return Array.from(new Set(reasons));
}

/* -------------------------------------------------------------------------- */
/*  Reconciliation                                                            */
/* -------------------------------------------------------------------------- */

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

function jobContext(job: Job): string {
  return [job.company, job.role, job.summary, ...job.stack, ...job.highlights.map((h) => h.text)].join(
    "\n",
  );
}

/** Reconcile the model's plan against the real data and answers. */
export function applyPlan(
  data: ResumeData,
  plan: LlmPlan,
  clarifications: Clarification[] = [],
): {
  summary: string;
  skills: SkillGroup[];
  experience: Job[];
  report: TailoringReport;
  answerFacts: AnswerFact[];
} {
  const answers = new Map(answered(clarifications).map((c) => [c.id, c]));
  const report: TailoringReport = { coverage: [], reverted: [], warnings: [] };

  /* Skills: real groups and items, reordered; additions only if an answer names them. */
  const realGroups = new Map(data.skills.map((g) => [g.label, g]));
  const planned = new Map<string, string[]>();
  for (const g of plan.skills ?? []) {
    if (g && realGroups.has(g.label) && !planned.has(g.label)) {
      planned.set(g.label, Array.isArray(g.items) ? g.items : []);
    }
  }
  const order = [...Array.from(planned.keys()), ...data.skills.map((g) => g.label).filter((l) => !planned.has(l))];
  const skills: SkillGroup[] = order.map((label) => {
    const real = realGroups.get(label)!;
    const wanted = (planned.get(label) ?? []).filter((i) => real.items.includes(i));
    const items = Array.from(new Set([...wanted, ...real.items]));
    return { label, items };
  });
  for (const add of plan.added_skills ?? []) {
    const group = skills.find((g) => g.label === add?.label);
    const answer = answers.get(add?.answer_id);
    const item = (add?.item ?? "").trim();
    if (!group || !answer || !item) continue;
    if (!answer.answer.toLowerCase().includes(item.toLowerCase())) {
      report.warnings.push(`Skipped adding skill "${item}": your answer doesn't mention it.`);
      continue;
    }
    if (!group.items.some((i) => i.toLowerCase() === item.toLowerCase())) group.items.push(item);
  }

  /* Experience: master order; each bullet checked against its own sources. */
  const planByJob = new Map<string, PlanHighlight[]>();
  for (const r of plan.roles ?? []) {
    const key = jobKey(r?.company, r?.role);
    if (!planByJob.has(key) && Array.isArray(r?.highlights)) planByJob.set(key, r.highlights);
  }

  const experience: Job[] = data.experience.map((job) => {
    const planned = planByJob.get(jobKey(job.company, job.role));
    if (!planned) return { ...job };

    const context = jobContext(job);
    const out: Highlight[] = [];
    const usedSources = new Set<number>();
    const usedAnswers = new Set<string>();

    for (const ph of planned) {
      const text = (ph?.text ?? "").trim();
      const idx = ph?.source_index;
      const source =
        Number.isInteger(idx) && idx! >= 0 && idx! < job.highlights.length
          ? job.highlights[idx!]
          : null;
      const answer = ph?.answer_id ? answers.get(ph.answer_id) : undefined;
      // An answer about a different job can't back a bullet on this one.
      const answerFits =
        answer && (!answer.company || jobKey(answer.company, answer.role ?? "") === jobKey(job.company, job.role));
      const answerText = answerFits ? answer!.answer : "";

      if (!source && !answerText) continue; // cites nothing real
      if (source && usedSources.has(idx!)) continue;
      if (!source && usedAnswers.has(ph.answer_id!)) continue;
      if (!text) {
        if (source) {
          out.push(source);
          usedSources.add(idx!);
        }
        continue;
      }

      // Numbers are checked against this bullet's own sources (not the whole
      // job), so a metric can't migrate from one bullet to another. The stack
      // is included for version numbers like "Python 3" or "OAuth2".
      const numberSource = [source?.text ?? "", answerText, job.summary, ...job.stack].join("\n");
      const termSource = [context, answerText].join("\n");
      const problems = unsupportedClaims(text, numberSource, termSource);

      if (problems.length === 0) {
        out.push({ ...(source ?? {}), text });
      } else {
        report.reverted.push({
          company: job.company,
          role: job.role,
          attempted: text,
          reason: problems.join("; "),
          kept: source ? source.text : null,
        });
        if (source) out.push(source);
      }
      if (source) usedSources.add(idx!);
      if (answerText && ph.answer_id) usedAnswers.add(ph.answer_id);
    }

    return { ...job, highlights: out.length ? out : job.highlights };
  });

  /* Summary: free text, so it can't be reverted piecemeal — flag instead. */
  const summary = (plan.summary ?? "").trim() || data.profile.tagline;
  const everything = [
    data.profile.tagline,
    ...data.profile.about,
    ...data.skills.flatMap((g) => [g.label, ...g.items]),
    ...data.experience.map(jobContext),
    ...Array.from(answers.values()).map((a) => a.answer),
  ].join("\n");
  const summaryProblems = unsupportedClaims(summary, everything, everything);
  if (summaryProblems.length) {
    report.warnings.push(
      `Check the summary before sending — ${summaryProblems.join("; ")} in your résumé or answers.`,
    );
  }

  report.coverage = (plan.coverage ?? []).filter(
    (c) =>
      c && typeof c.requirement === "string" && ["covered", "partial", "gap"].includes(c.status),
  );

  /* Answer facts: the model's cleanup of each job-specific answer, held to
     the answer's own facts. Only answers tied to a real job qualify. */
  const realJobs = new Map(data.experience.map((j) => [jobKey(j.company, j.role), j]));
  const answerFacts: AnswerFact[] = [];
  const seenFacts = new Set<string>();
  for (const f of plan.answer_facts ?? []) {
    const a = answers.get(f?.answer_id);
    const text = (f?.text ?? "").trim();
    if (!a || !a.company || !a.role || !text || seenFacts.has(a.id)) continue;
    const job = realJobs.get(jobKey(a.company, a.role));
    if (!job) continue;
    const problems = unsupportedClaims(text, a.answer, [jobContext(job), a.answer].join("\n"));
    if (problems.length) {
      report.warnings.push(
        `Couldn't clean up your answer to "${a.question}" without changing its facts (${problems.join("; ")}).`,
      );
      continue;
    }
    seenFacts.add(a.id);
    const category = CATEGORIES.includes(f.category as HighlightCategory)
      ? (f.category as HighlightCategory)
      : undefined;
    answerFacts.push({
      answerId: a.id,
      company: job.company,
      role: job.role,
      highlight: { text, ...(category ? { category } : {}), featured: false },
    });
  }

  return { summary, skills, experience, report, answerFacts };
}

/* -------------------------------------------------------------------------- */
/*  Drafts                                                                    */
/* -------------------------------------------------------------------------- */

export type TailorDraftPatch = Partial<
  Pick<
    TailorDraft,
    "label" | "jobDescription" | "requirements" | "clarifications" | "bank" | "includeCoverLetter"
  >
>;

/**
 * Apply an autosave patch to a stored draft. Undefined fields keep their
 * stored value, so a save of just the posting text can't wipe out an
 * analysis the server stored a moment earlier. Null clears explicitly.
 */
export function mergeDraft(cur: TailorDraft, patch: TailorDraftPatch, now: string): TailorDraft {
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== undefined),
  ) as TailorDraftPatch;
  return { ...cur, ...defined, id: cur.id, createdAt: cur.createdAt, updatedAt: now };
}
