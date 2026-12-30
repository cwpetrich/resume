import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCoverLetterPrompt, parseCoverLetter } from "./coverLetterPlan";
import type { ResumeData } from "./data";
import type { Clarification } from "./tailorPlan";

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
        ],
        stack: ["TypeScript"],
      },
    ],
    skills: [{ label: "Languages", items: ["TypeScript"] }],
    projects: [
      {
        name: "Widget",
        slug: "widget",
        description: "A useful widget.",
        stack: ["TypeScript"],
      },
    ],
    education: [
      {
        school: "State U",
        credential: "B.S. Computer Science",
        period: "2015 — 2019",
      },
    ],
  };
}

test("parseCoverLetter parses clean JSON", () => {
  const plan = parseCoverLetter('{"letter":"Dear Hiring Manager,\\n\\nHello."}');
  assert.equal(plan.letter, "Dear Hiring Manager,\n\nHello.");
});

test("parseCoverLetter strips markdown code fences", () => {
  const raw = '```json\n{"letter":"Dear Hiring Manager,"}\n```';
  const plan = parseCoverLetter(raw);
  assert.equal(plan.letter, "Dear Hiring Manager,");
});

test("parseCoverLetter rejects invalid JSON", () => {
  assert.throws(() => parseCoverLetter("not json"), /did not return valid JSON/);
});

test("parseCoverLetter rejects well-formed JSON missing letter", () => {
  assert.throws(
    () => parseCoverLetter('{"summary":"s"}'),
    /Malformed cover letter response/,
  );
});

test("parseCoverLetter rejects a blank letter", () => {
  assert.throws(() => parseCoverLetter('{"letter":"   "}'), /empty cover letter/);
});

test("buildCoverLetterPrompt embeds the job description and real facts", () => {
  const data = makeData();
  const prompt = buildCoverLetterPrompt(data, "We need a TypeScript engineer at Globex.");
  assert.ok(prompt.includes("We need a TypeScript engineer at Globex."));
  assert.ok(prompt.includes("Jane Doe"));
  assert.ok(prompt.includes("(achievement) Did A"));
  assert.ok(prompt.includes("(metric) Did B"));
  assert.ok(prompt.includes("Widget"));
  assert.ok(prompt.includes("State U"));
  assert.ok(prompt.includes("never invent"));
  assert.ok(prompt.includes("Do NOT include a date"));
});

test("buildCoverLetterPrompt includes answered clarifying questions, not skipped ones", () => {
  const qs: Clarification[] = [
    {
      id: "q1",
      question: "Have you run Kubernetes in production?",
      requirement: "Kubernetes",
      company: "Acme",
      role: "Senior Engineer",
      answer: "  Yes — ran 40 services on EKS.  ",
    },
    {
      id: "q2",
      question: "Have you used Terraform?",
      requirement: "Terraform",
      company: null,
      role: null,
      answer: "",
    },
  ];
  const prompt = buildCoverLetterPrompt(makeData(), "Platform role.", qs);
  assert.match(prompt, /Yes — ran 40 services on EKS\./);
  assert.match(prompt, /Acme — Senior Engineer/);
  assert.doesNotMatch(prompt, /Have you used Terraform\?/);
  assert.match(prompt, /lacks that experience/);
});

test("buildCoverLetterPrompt says (none) when there are no answers", () => {
  const prompt = buildCoverLetterPrompt(makeData(), "Platform role.");
  assert.match(prompt, /CLARIFYING QUESTIONS \(JSON\):\n\(none\)/);
});
