import "server-only";
import type { ResumeData, Job, SkillGroup } from "./data";
import { buildPrompt, parsePlan, applyPlan } from "./tailorPlan";
import { buildCoverLetterPrompt, parseCoverLetter } from "./coverLetterPlan";

/**
 * Job-application tailoring: given a job posting, ask an LLM to pick and
 * reorder from the candidate's REAL résumé data so the most relevant recent
 * experience and skills surface first — without ever inventing facts.
 * The same posting can also produce a cover letter, written from those facts.
 *
 * The prompt-building and plan-reconciliation logic (the part that actually
 * guarantees no fabrication) lives in ./tailorPlan, which has no secrets or
 * "server-only" guard and is covered by lib/tailorPlan.test.ts. Cover-letter
 * prompt/parse lives in ./coverLetterPlan. This file is just the network call
 * + wiring, which needs the real API key and so can't run in a plain test
 * process.
 */

const MODEL = process.env.TAILOR_MODEL || "claude-sonnet-5-5";

export interface TailoredResult {
  summary: string;
  skills: SkillGroup[];
  experience: Job[];
  model: string;
}

async function callClaude(prompt: string): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is not configured. Add it to .env.local to use résumé tailoring.",
    );
  }

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      // Sonnet 5.5 thinks adaptively by default; thinking tokens count
      // against max_tokens, so leave headroom. Medium effort is plenty for
      // picking/reordering existing résumé content.
      max_tokens: 16000,
      output_config: { effort: "medium" },
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Anthropic API error ${res.status}: ${body.slice(0, 500)}`);
  }

  const json = (await res.json()) as {
    content?: { type: string; text?: string }[];
    stop_reason?: string;
  };
  if (json.stop_reason === "refusal") {
    throw new Error("Anthropic declined to generate a response for this posting.");
  }
  if (json.stop_reason === "max_tokens") {
    throw new Error("Anthropic response was cut off (max_tokens reached).");
  }
  const text = json.content?.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Anthropic response had no text content.");
  return text;
}

export async function generateTailoredResume(
  data: ResumeData,
  jobDescription: string,
): Promise<TailoredResult> {
  const prompt = buildPrompt(data, jobDescription);
  const raw = await callClaude(prompt);
  const plan = parsePlan(raw);
  const resolved = applyPlan(data, plan);
  return { ...resolved, model: MODEL };
}

export interface CoverLetterResult {
  coverLetter: string;
  model: string;
}

/** Write a cover letter for the same posting, from the candidate's real facts. */
export async function generateCoverLetter(
  data: ResumeData,
  jobDescription: string,
): Promise<CoverLetterResult> {
  const prompt = buildCoverLetterPrompt(data, jobDescription);
  const raw = await callClaude(prompt);
  const plan = parseCoverLetter(raw);
  return { coverLetter: plan.letter, model: MODEL };
}
