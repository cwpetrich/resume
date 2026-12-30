import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyPlan,
  parsePlan,
  parseAnalysis,
  toClarifications,
  buildPrompt,
  buildAnalysisPrompt,
  sortJobsLikeMaster,
  unsupportedClaims,
  mergeDraft,
  type Clarification,
  type LlmPlan,
  type PlanHighlight,
} from "./tailorPlan";
import type { ResumeData } from "./data";

function makeData(): ResumeData {
  return {
    profile: {
      name: "Jane Doe",
      username: "jane",
      host: "example.com",
      title: "Engineer",
      tagline: "Generalist engineer.",
      location: "Remote",
      email: "jane@example.com",
      about: ["Paragraph one."],
      stats: [],
    },
    socials: [],
    experience: [
      {
        company: "Acme",
        role: "Senior Engineer",
        period: "2022 — Present",
        location: "Remote",
        summary: "Built things.",
        highlights: [
          { text: "Did A", category: "achievement" },
          { text: "Did B", category: "metric" },
          { text: "Did C" },
        ],
        stack: ["TypeScript"],
      },
      {
        company: "Globex",
        role: "Engineer",
        period: "2019 — 2022",
        location: "Remote",
        summary: "Built other things.",
        highlights: [{ text: "Did D" }, { text: "Did E", category: "leadership" }],
        stack: ["C#"],
      },
    ],
    skills: [
      { label: "Languages", items: ["TypeScript", "C#"] },
      { label: "Infra", items: ["Docker"] },
    ],
    projects: [],
    education: [],
  };
}

const texts = (hs: { text: string }[]) => hs.map((h) => h.text);


const h = (source_index: number | null, text = "", answer_id: string | null = null): PlanHighlight => ({
  source_index,
  answer_id,
  text,
});

function plan(p: Partial<LlmPlan> = {}): LlmPlan {
  return {
    summary: "s",
    skills: [],
    added_skills: [],
    roles: [],
    coverage: [],
    answer_facts: [],
    ...p,
  };
}

const acmeRole = (highlights: PlanHighlight[]) => ({
  company: "Acme",
  role: "Senior Engineer",
  highlights,
});

const answer = (p: Partial<Clarification>): Clarification => ({
  id: "q1",
  question: "Have you used Kubernetes?",
  requirement: "Kubernetes",
  company: "Acme",
  role: "Senior Engineer",
  answer: "",
  ...p,
});

/* ------------------------------- parsing ------------------------------- */

test("parsePlan parses clean JSON and defaults optional arrays", () => {
  const p = parsePlan('{"summary":"s","skills":[{"label":"Languages","items":[]}],"roles":[]}');
  assert.equal(p.summary, "s");
  assert.deepEqual(p.added_skills, []);
  assert.deepEqual(p.coverage, []);
});

test("parsePlan strips markdown code fences", () => {
  assert.equal(parsePlan('```json\n{"summary":"s","skills":[],"roles":[]}\n```').summary, "s");
});

test("parsePlan rejects invalid JSON", () => {
  assert.throws(() => parsePlan("not json"), /did not return valid JSON/);
});

test("parsePlan rejects well-formed JSON missing required fields", () => {
  assert.throws(() => parsePlan('{"summary":"s"}'), /Malformed tailoring response/);
});

test("parseAnalysis nulls out job references that don't match a real job", () => {
  const raw = JSON.stringify({
    requirements: [{ id: "r1", text: "Kubernetes", importance: "required", coverage: "none", evidence: "" }],
    questions: [
      { id: "q1", requirement_ids: ["r1"], question: "Real job?", company: "Acme", role: "Senior Engineer" },
      { id: "q2", requirement_ids: ["r1"], question: "Fake job?", company: "Initech", role: "CTO" },
    ],
  });
  const a = parseAnalysis(raw, makeData());
  assert.equal(a.questions[0].company, "Acme");
  assert.equal(a.questions[1].company, null);
  assert.equal(a.questions[1].role, null);
  const cs = toClarifications(a);
  assert.equal(cs[0].requirement, "Kubernetes");
  assert.equal(cs[0].answer, "");
});

/* ------------------------------- prompts ------------------------------- */

test("buildPrompt embeds the job description, highlight text, and categories", () => {
  const prompt = buildPrompt(makeData(), "We need a TypeScript engineer.");
  assert.ok(prompt.includes("We need a TypeScript engineer."));
  assert.ok(prompt.includes("[0] (achievement) Did A"));
  assert.ok(prompt.includes("[1] (metric) Did B"));
  assert.ok(prompt.includes("[2] Did C")); // uncategorized: no parenthetical
  assert.ok(prompt.includes("[1] (leadership) Did E"));
  assert.ok(prompt.includes("Never invent"));
});

test("buildPrompt includes answered clarifications only", () => {
  const prompt = buildPrompt(makeData(), "JD", [
    answer({ id: "q1", answer: "Yes, ran 3 clusters on EKS." }),
    answer({ id: "q2", question: "Skipped question?", answer: "  " }),
  ]);
  assert.ok(prompt.includes("Yes, ran 3 clusters on EKS."));
  assert.ok(!prompt.includes("Skipped question?"));
});

test("buildAnalysisPrompt asks for neutral, non-leading questions", () => {
  const prompt = buildAnalysisPrompt(makeData(), "JD text");
  assert.ok(prompt.includes("JD text"));
  assert.ok(prompt.includes("Did A"));
  assert.ok(/not leading/.test(prompt));
});

/* ------------------------------ fact check ----------------------------- */

test("unsupportedClaims passes rewording that adds no facts", () => {
  const src = "Built a deploy pipeline in TypeScript that cut release time by 40%";
  assert.deepEqual(
    unsupportedClaims("Owned the deploy pipeline (TypeScript), cutting release time 40%", src, src),
    [],
  );
});

test("unsupportedClaims flags invented numbers", () => {
  const src = "Cut release time significantly";
  assert.match(unsupportedClaims("Cut release time by 60%", src, src).join(), /"60"/);
});

test("unsupportedClaims flags invented tools and acronyms mid-sentence", () => {
  const src = "Built build automation for the web app";
  const problems = unsupportedClaims("Built CI/CD automation on Kubernetes for the web app", src, src);
  assert.ok(problems.some((p) => p.includes("CI/CD")));
  assert.ok(problems.some((p) => p.includes("Kubernetes")));
});

test("unsupportedClaims ignores a capitalized verb at the start of a sentence", () => {
  const src = "led the team";
  assert.deepEqual(unsupportedClaims("Led the team. Mentored the team", src, src), []);
});

test("unsupportedClaims accepts tech punctuation and plurals found in the source", () => {
  const src = "Wrote Node.js services and a REST API in C#";
  assert.deepEqual(unsupportedClaims("Designed REST APIs in C# and Node.js", src, src), []);
  assert.ok(unsupportedClaims("Designed services in C++", src, src).length > 0);
});

/* ---------------------------- reconciliation --------------------------- */

test("applyPlan never fabricates: unknown company/role pairs are ignored", () => {
  const result = applyPlan(
    makeData(),
    plan({ roles: [{ company: "Nonexistent Co", role: "Ghost Role", highlights: [h(0, "Did A")] }] }),
  );
  assert.deepEqual(result.experience.map((j) => j.company), ["Acme", "Globex"]);
});

test("applyPlan never drops a real job the model omitted from its plan", () => {
  const result = applyPlan(makeData(), plan({ roles: [acmeRole([h(1)])] }));
  assert.equal(result.experience.length, 2);
  // Globex wasn't mentioned, so it keeps all its original highlights verbatim.
  assert.deepEqual(texts(result.experience[1].highlights), ["Did D", "Did E"]);
});

test("applyPlan selects/reorders by index; empty text keeps the original wording", () => {
  const result = applyPlan(makeData(), plan({ roles: [acmeRole([h(2), h(0)])] }));
  assert.deepEqual(texts(result.experience[0].highlights), ["Did C", "Did A"]);
});

test("applyPlan accepts a rewrite that adds no facts and keeps its category", () => {
  const result = applyPlan(makeData(), plan({ roles: [acmeRole([h(1, "Did B again")])] }));
  assert.deepEqual(result.experience[0].highlights, [{ text: "Did B again", category: "metric" }]);
  assert.deepEqual(result.report.reverted, []);
});

test("applyPlan reverts a rewrite that adds an unsupported claim, and reports it", () => {
  const result = applyPlan(
    makeData(),
    plan({ roles: [acmeRole([h(0, "Did A on Kubernetes, saving 30%")])] }),
  );
  assert.deepEqual(texts(result.experience[0].highlights), ["Did A"]);
  const r = result.report.reverted[0];
  assert.equal(r.kept, "Did A");
  assert.match(r.reason, /Kubernetes/);
  assert.match(r.reason, /"30"/);
});

test("applyPlan allows the job's own stack terms in a rewrite", () => {
  const result = applyPlan(makeData(), plan({ roles: [acmeRole([h(0, "Did A in TypeScript")])] }));
  assert.deepEqual(texts(result.experience[0].highlights), ["Did A in TypeScript"]);
});

test("applyPlan does not let a number migrate from one bullet to another", () => {
  const data = makeData();
  data.experience[0].highlights = [{ text: "Cut costs 25%" }, { text: "Did A" }];
  const result = applyPlan(data, plan({ roles: [acmeRole([h(1, "Did A, cutting costs 25%")])] }));
  assert.deepEqual(texts(result.experience[0].highlights), ["Did A"]);
});

test("applyPlan builds a new bullet from an answer, and allows its facts", () => {
  const qa = [answer({ answer: "Yes, I ran 3 Kubernetes clusters." })];
  const result = applyPlan(
    makeData(),
    plan({ roles: [acmeRole([h(null, "Ran 3 Kubernetes clusters", "q1"), h(0, "", "q1")])] }),
    qa,
  );
  assert.deepEqual(texts(result.experience[0].highlights), ["Ran 3 Kubernetes clusters", "Did A"]);
});

test("applyPlan ignores bullets citing a skipped answer or nothing real", () => {
  const qa = [answer({ answer: "" })];
  const result = applyPlan(
    makeData(),
    plan({ roles: [acmeRole([h(null, "Ran Kubernetes", "q1"), h(99, "x"), h(null, "made up"), h(1)])] }),
    qa,
  );
  assert.deepEqual(texts(result.experience[0].highlights), ["Did B"]);
});

test("applyPlan won't use an answer about one job on a different job", () => {
  const qa = [answer({ answer: "Yes, Kubernetes at Acme." })];
  const result = applyPlan(
    makeData(),
    plan({ roles: [{ company: "Globex", role: "Engineer", highlights: [h(null, "Ran Kubernetes", "q1"), h(0)] }] }),
    qa,
  );
  assert.deepEqual(texts(result.experience[1].highlights), ["Did D"]);
});

test("applyPlan falls back to all highlights when nothing valid survives", () => {
  const result = applyPlan(makeData(), plan({ roles: [acmeRole([h(99, "x"), h(-1, "y")])] }));
  assert.deepEqual(texts(result.experience[0].highlights), ["Did A", "Did B", "Did C"]);
});

test("applyPlan never touches company/role/period/location/stack", () => {
  const result = applyPlan(makeData(), plan({ roles: [acmeRole([h(0)])] }));
  const acme = result.experience[0];
  assert.equal(acme.period, "2022 — Present");
  assert.equal(acme.location, "Remote");
  assert.deepEqual(acme.stack, ["TypeScript"]);
});

test("applyPlan keeps jobs in master order even if the model reorders them", () => {
  const result = applyPlan(
    makeData(),
    plan({
      roles: [
        { company: "Globex", role: "Engineer", highlights: [h(1)] },
        acmeRole([h(2)]),
      ],
    }),
  );
  assert.deepEqual(result.experience.map((j) => j.company), ["Acme", "Globex"]);
  assert.deepEqual(texts(result.experience[0].highlights), ["Did C"]);
  assert.deepEqual(texts(result.experience[1].highlights), ["Did E"]);
});

test("applyPlan reorders skill groups and items, never inventing either", () => {
  const result = applyPlan(
    makeData(),
    plan({
      skills: [
        { label: "Infra", items: ["Docker"] },
        { label: "made-up-label", items: ["Rust"] },
        { label: "Languages", items: ["C#", "Haskell"] },
      ],
    }),
  );
  assert.deepEqual(result.skills, [
    { label: "Infra", items: ["Docker"] },
    { label: "Languages", items: ["C#", "TypeScript"] }, // Haskell dropped, TypeScript kept
  ]);
});

test("applyPlan adds a skill only when an answer names it", () => {
  const qa = [answer({ answer: "Yes, Kubernetes for two years." })];
  const result = applyPlan(
    makeData(),
    plan({
      added_skills: [
        { label: "Infra", item: "Kubernetes", answer_id: "q1" },
        { label: "Infra", item: "Terraform", answer_id: "q1" },
        { label: "Infra", item: "Helm", answer_id: "q9" },
      ],
    }),
    qa,
  );
  assert.deepEqual(result.skills.find((g) => g.label === "Infra")!.items, ["Docker", "Kubernetes"]);
  assert.ok(result.report.warnings.some((w) => w.includes("Terraform")));
});

test("applyPlan flags (but keeps) a summary with unsupported claims", () => {
  const result = applyPlan(makeData(), plan({ summary: "Engineer with 15 years of Kubernetes." }));
  assert.equal(result.summary, "Engineer with 15 years of Kubernetes.");
  assert.ok(result.report.warnings.some((w) => w.includes("Kubernetes") && w.includes("15")));
});

test("applyPlan falls back to the profile tagline when summary is blank", () => {
  const data = makeData();
  assert.equal(applyPlan(data, plan({ summary: "   " })).summary, data.profile.tagline);
});

test("applyPlan keeps only well-formed coverage rows", () => {
  const result = applyPlan(
    makeData(),
    plan({
      coverage: [
        { requirement: "TypeScript", status: "covered", note: "Acme" },
        { requirement: "Bad", status: "maybe" as never, note: "" },
      ],
    }),
  );
  assert.deepEqual(result.report.coverage.map((c) => c.requirement), ["TypeScript"]);
});

test("applyPlan returns a cleaned-up answer as a tailoring-only fact", () => {
  const qa = [answer({ answer: "yeah so i ran like 3 kubernetes clusters, mostly for staging stuff" })];
  const result = applyPlan(
    makeData(),
    plan({
      answer_facts: [
        { answer_id: "q1", text: "Ran 3 Kubernetes clusters for staging environments", category: "scope" },
      ],
    }),
    qa,
  );
  assert.deepEqual(result.answerFacts, [
    {
      answerId: "q1",
      company: "Acme",
      role: "Senior Engineer",
      highlight: {
        text: "Ran 3 Kubernetes clusters for staging environments",
        category: "scope",
        featured: false,
      },
    },
  ]);
});

test("applyPlan rejects a cleanup that adds facts the answer didn't contain", () => {
  const qa = [answer({ answer: "I ran some Kubernetes clusters." })];
  const result = applyPlan(
    makeData(),
    plan({
      answer_facts: [
        { answer_id: "q1", text: "Ran 12 Kubernetes clusters on AWS", category: null },
      ],
    }),
    qa,
  );
  assert.deepEqual(result.answerFacts, []);
  assert.ok(result.report.warnings.some((w) => w.includes("AWS") && w.includes("12")));
});

test("applyPlan ignores cleanups for general, skipped, or unknown answers", () => {
  const qa = [
    answer({ id: "q1", company: null, role: null, answer: "Yes, Kubernetes." }),
    answer({ id: "q2", answer: "" }),
  ];
  const result = applyPlan(
    makeData(),
    plan({
      answer_facts: [
        { answer_id: "q1", text: "Used Kubernetes", category: null },
        { answer_id: "q2", text: "Used Kubernetes", category: null },
        { answer_id: "q9", text: "Used Kubernetes", category: null },
      ],
    }),
    qa,
  );
  assert.deepEqual(result.answerFacts, []);
});

test("buildPrompt asks for neutral, fact-preserving answer cleanups", () => {
  const prompt = buildPrompt(makeData(), "JD", [answer({ answer: "Yes." })]);
  assert.ok(prompt.includes('"answer_facts"'));
  assert.ok(/add nothing/.test(prompt));
});

test("sortJobsLikeMaster restores master order and keeps unknown jobs at the end", () => {
  const data = makeData();
  const [acme, globex] = data.experience;
  const gone = { ...acme, company: "Defunct", role: "Intern" };
  const sorted = sortJobsLikeMaster(data.experience, [gone, globex, acme]);
  assert.deepEqual(sorted.map((j) => j.company), ["Acme", "Globex", "Defunct"]);
});

test("mergeDraft keeps a stored analysis when a later save omits it", () => {
  const reqs = [
    { id: "r1", text: "K8s", importance: "required" as const, coverage: "none" as const, evidence: "" },
  ];
  const cur = {
    id: "d1",
    createdAt: "t0",
    updatedAt: "t1",
    label: "Acme",
    jobDescription: "JD",
    requirements: reqs,
    clarifications: [answer({ answer: "yes" })],
    bank: ["q1"],
    includeCoverLetter: false,
  };
  const next = mergeDraft(cur, { label: "Acme — SRE", jobDescription: "JD", requirements: undefined }, "t2");
  assert.equal(next.label, "Acme — SRE");
  assert.deepEqual(next.requirements, reqs);
  assert.equal(next.clarifications[0].answer, "yes");
  assert.deepEqual(next.bank, ["q1"]);
  assert.equal(next.includeCoverLetter, false, "omitted cover-letter choice is kept");
  assert.equal(next.createdAt, "t0");
  assert.equal(next.updatedAt, "t2");
});

test("mergeDraft clears the analysis when explicitly set to null", () => {
  const cur = {
    id: "d1",
    createdAt: "t0",
    updatedAt: "t1",
    label: "",
    jobDescription: "JD",
    requirements: [],
    clarifications: [answer({})],
    bank: [],
    includeCoverLetter: true,
  };
  const next = mergeDraft(cur, { requirements: null, clarifications: [], bank: [] }, "t2");
  assert.equal(next.requirements, null);
  assert.deepEqual(next.clarifications, []);
});

test("mergeDraft updates the cover-letter choice when it is sent", () => {
  const cur = {
    id: "d1",
    createdAt: "t0",
    updatedAt: "t1",
    label: "",
    jobDescription: "JD",
    requirements: null,
    clarifications: [],
    bank: [],
    includeCoverLetter: true,
  };
  const next = mergeDraft(cur, { includeCoverLetter: false }, "t2");
  assert.equal(next.includeCoverLetter, false);
});
