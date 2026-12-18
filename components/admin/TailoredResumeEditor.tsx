"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useTransition } from "react";
import type {
  Profile,
  SocialLink,
  SchoolEntry,
  Job,
  Highlight,
  SkillGroup,
} from "@/lib/data";
import type { TailoredResumeEdit } from "@/lib/resume";
import type { Clarification, TailoringReport } from "@/lib/tailorPlan";
import {
  updateTailoredResumeAction,
  generateCoverLetterAction,
} from "@/app/admin/actions";
import ResumeDocument from "@/components/ResumeDocument";
import CoverLetterDocument from "@/components/CoverLetterDocument";
import DownloadResume from "@/components/DownloadResume";
import { TextInput, TextArea, StringList, ListEditor, inputCls } from "./ui";

type DocTab = "resume" | "letter";

/**
 * Viewer + editor for one saved tailored résumé (/admin/tailored/[id]).
 *
 * View mode is the printable document. Edit mode puts a form next to a live
 * preview so every change is visible before saving. Edits are free-form: the
 * no-fabrication guarantee applies to what the LLM generates, not to what the
 * owner writes by hand. Header (name/contact) and education are always read
 * from the master résumé, so they aren't editable here. The same page also
 * holds the cover letter generated for this posting.
 */
export default function TailoredResumeEditor({
  id,
  initial,
  masterExperience,
  profile,
  socials,
  education,
  jobDescription,
  clarifications,
  report,
  meta,
}: {
  id: string;
  initial: TailoredResumeEdit;
  /** The full master job list, used to offer highlights the model left out. */
  masterExperience: Job[];
  profile: Profile;
  socials: SocialLink[];
  education: SchoolEntry[];
  jobDescription: string;
  clarifications?: Clarification[];
  report?: TailoringReport;
  meta: { createdAt: string; model: string; editedAt?: string };
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [tab, setTab] = useState<DocTab>("resume");
  const [editedAt, setEditedAt] = useState(meta.editedAt);
  const [status, setStatus] = useState<null | "ok" | string>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const patch = (p: Partial<TailoredResumeEdit>) => {
    setStatus(null);
    setDraft((d) => ({ ...d, ...p }));
  };

  const save = useCallback(() => {
    setStatus(null);
    start(async () => {
      const res = await updateTailoredResumeAction(id, draft);
      if (res.ok) {
        setSaved(draft);
        setEditedAt(new Date().toISOString());
        setStatus("ok");
      } else {
        setStatus(res.error || "save failed");
      }
    });
  }, [id, draft]);

  const discard = () => {
    if (dirty && !confirm("Discard your unsaved changes?")) return;
    setDraft(saved);
    setStatus(null);
    setEditing(false);
  };

  const switchTab = (next: DocTab) => {
    if (next === tab) return;
    if (dirty && !confirm("Leave this tab without saving your changes?")) return;
    if (dirty) setDraft(saved);
    setEditing(false);
    setStatus(null);
    setTab(next);
  };

  const generateLetter = () => {
    if (
      draft.coverLetter.trim() &&
      !confirm("Replace the current cover letter with a newly generated one?")
    ) {
      return;
    }
    setStatus(null);
    start(async () => {
      const res = await generateCoverLetterAction(id);
      if (res.ok && res.coverLetter) {
        const next = { ...saved, coverLetter: res.coverLetter };
        setSaved(next);
        setDraft((d) => ({ ...d, coverLetter: res.coverLetter! }));
        setEditing(false);
        setTab("letter");
        setStatus("ok");
      } else {
        setStatus(res.error || "cover letter generation failed");
      }
    });
  };

  const copyLetter = async () => {
    try {
      await navigator.clipboard.writeText(draft.coverLetter);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setStatus("could not copy the cover letter");
    }
  };

  // Don't lose work: warn on tab close / reload, and save on Ctrl/Cmd-S.
  useEffect(() => {
    if (!editing) return;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        if (dirty && !pending) save();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("keydown", onKey);
    };
  }, [editing, dirty, pending, save]);

  const doc = (
    <ResumeDocument
      profile={profile}
      socials={socials}
      education={education}
      summary={draft.summary}
      skills={draft.skills}
      experience={draft.experience}
    />
  );

  const letterDoc = (
    <CoverLetterDocument
      profile={profile}
      socials={socials}
      letter={draft.coverLetter}
    />
  );

  const hasLetter = Boolean(draft.coverLetter.trim());

  const btn =
    "rounded border px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50";
  const primary = `${btn} border-term-accent bg-term-accent/10 text-term-accent hover:bg-term-accent/20`;
  const secondary = `${btn} border-term-border text-term-dim hover:text-term-fg`;

  return (
    <div className="min-h-screen bg-white">
      <div className="no-print sticky top-0 z-10 border-b border-term-border bg-term-bg px-5 py-3">
        <div
          className={
            "mx-auto flex items-center justify-between gap-4 " +
            (editing ? "max-w-7xl" : "max-w-3xl")
          }
        >
          <div className="min-w-0 flex-1">
            <Link
              href="/admin#tailor"
              className="text-xs text-term-dim hover:text-term-accent"
              onClick={(e) => {
                if (dirty && !confirm("Leave without saving your changes?")) {
                  e.preventDefault();
                }
              }}
            >
              ← back to admin
            </Link>
            {editing ? (
              <input
                value={draft.label}
                onChange={(e) => patch({ label: e.target.value })}
                placeholder="label (e.g. company — role)"
                aria-label="label"
                className={inputCls + " mt-0.5 max-w-md py-1 font-semibold"}
              />
            ) : (
              <p className="truncate text-sm font-semibold text-term-fg">
                {saved.label}
              </p>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-3">
            {status === "ok" && !dirty && (
              <span className="text-xs text-term-accent">✓ saved</span>
            )}
            {status && status !== "ok" && (
              <span className="max-w-xs truncate text-xs text-red-400" title={status}>
                {status}
              </span>
            )}
            {editing ? (
              dirty ? (
                <>
                  <button type="button" onClick={discard} className={secondary}>
                    discard
                  </button>
                  <button
                    type="button"
                    onClick={save}
                    disabled={pending}
                    className={primary}
                  >
                    {pending ? "saving…" : "save"}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setStatus(null);
                    setEditing(false);
                  }}
                  className={primary}
                >
                  done
                </button>
              )
            ) : tab === "letter" ? (
              <>
                <button
                  type="button"
                  onClick={generateLetter}
                  disabled={pending}
                  className={secondary}
                >
                  {pending
                    ? "working…"
                    : hasLetter
                      ? "regenerate"
                      : "generate cover letter"}
                </button>
                {hasLetter && (
                  <>
                    <button
                      type="button"
                      onClick={copyLetter}
                      className={secondary}
                    >
                      {copied ? "copied" : "copy"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      className={secondary}
                    >
                      ✎ edit
                    </button>
                    <DownloadResume
                      pdfTitle={`${profile.name} — ${saved.label} — Cover Letter`}
                      label="⤓ download cover letter (.pdf)"
                    />
                  </>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className={secondary}
                >
                  ✎ edit
                </button>
                <DownloadResume
                  pdfTitle={`${profile.name} — ${saved.label} — Résumé`}
                />
              </>
            )}
          </div>
        </div>
      </div>

      <div className="no-print mx-auto flex max-w-3xl gap-2 px-6 pt-4">
        <TabButton active={tab === "resume"} onClick={() => switchTab("resume")}>
          résumé
        </TabButton>
        <TabButton active={tab === "letter"} onClick={() => switchTab("letter")}>
          cover letter
        </TabButton>
      </div>

      {editing && tab === "letter" ? (
        <div className="mx-auto grid max-w-7xl gap-6 px-5 py-6 lg:grid-cols-2">
          <div className="no-print space-y-6 rounded-lg border border-term-border bg-term-bg p-5">
            <p className="text-xs text-term-dim">
              Changes apply only to this cover letter. The letterhead always
              comes from your main résumé. Ctrl/⌘-S saves.
            </p>
            <TextArea
              label="cover letter"
              value={draft.coverLetter}
              onChange={(coverLetter) => patch({ coverLetter })}
              rows={18}
            />
          </div>
          <div className="lg:sticky lg:top-24 lg:max-h-[calc(100vh-7rem)] lg:self-start lg:overflow-y-auto">
            <span className="no-print mb-2 block text-xs uppercase tracking-wide text-gray-500">
              preview{dirty ? " — unsaved" : ""}
            </span>
            <div className="resume-doc rounded border border-gray-200 p-6 text-black shadow-sm print:border-0 print:p-0 print:shadow-none">
              {letterDoc}
            </div>
          </div>
        </div>
      ) : editing ? (
        <div className="mx-auto grid max-w-7xl gap-6 px-5 py-6 lg:grid-cols-2">
          <div className="no-print space-y-6 rounded-lg border border-term-border bg-term-bg p-5">
            <p className="text-xs text-term-dim">
              Changes apply only to this tailored version. Header and education
              always come from your main résumé. Ctrl/⌘-S saves.
            </p>
            <TextArea
              label="summary"
              value={draft.summary}
              onChange={(summary) => patch({ summary })}
              rows={5}
            />
            <EditorSection title="Skills">
              <ListEditor<SkillGroup>
                items={draft.skills}
                onChange={(skills) => patch({ skills })}
                blank={() => ({ label: "", items: [] })}
                addLabel="add group"
                titleOf={(g) => g.label}
                render={(g, update) => (
                  <>
                    <TextInput
                      label="group label"
                      value={g.label}
                      onChange={(v) => update({ label: v })}
                    />
                    <StringList
                      label="items"
                      values={g.items}
                      onChange={(items) => update({ items })}
                      placeholder="React"
                    />
                  </>
                )}
              />
            </EditorSection>
            <EditorSection title="Experience">
              <ListEditor<Job>
                items={draft.experience}
                onChange={(experience) => patch({ experience })}
                blank={() => ({
                  company: "",
                  role: "",
                  period: "",
                  location: "",
                  summary: "",
                  highlights: [],
                  stack: [],
                })}
                addLabel="add job"
                titleOf={(jb) => [jb.role, jb.company].filter(Boolean).join(" @ ")}
                render={(jb, update) => (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <TextInput label="role" value={jb.role} onChange={(v) => update({ role: v })} />
                      <TextInput label="company" value={jb.company} onChange={(v) => update({ company: v })} />
                      <TextInput label="period" value={jb.period} onChange={(v) => update({ period: v })} />
                      <TextInput label="location" value={jb.location} onChange={(v) => update({ location: v })} />
                    </div>
                    <TextArea
                      label="summary"
                      value={jb.summary}
                      onChange={(v) => update({ summary: v })}
                      rows={2}
                    />
                    <HighlightsEditor
                      values={jb.highlights}
                      onChange={(highlights) => update({ highlights })}
                      master={
                        masterExperience.find(
                          (m) => m.company === jb.company && m.role === jb.role,
                        )?.highlights ?? []
                      }
                    />
                  </>
                )}
              />
            </EditorSection>
          </div>

          {/* Live preview, kept in view while scrolling the form. */}
          <div className="lg:sticky lg:top-24 lg:max-h-[calc(100vh-7rem)] lg:self-start lg:overflow-y-auto">
            <span className="no-print mb-2 block text-xs uppercase tracking-wide text-gray-500">
              preview{dirty ? " — unsaved" : ""}
            </span>
            <div className="resume-doc rounded border border-gray-200 p-6 text-black shadow-sm print:border-0 print:p-0 print:shadow-none">
              {doc}
            </div>
          </div>
        </div>
      ) : tab === "letter" ? (
        <>
          {hasLetter ? (
            <div className="resume-doc mx-auto max-w-3xl px-6 py-8 text-black print:p-0">
              {letterDoc}
            </div>
          ) : (
            <div className="no-print mx-auto max-w-3xl px-6 py-12 text-center">
              <p className="text-sm text-gray-600">
                No cover letter yet for this posting.
              </p>
              <button
                type="button"
                onClick={generateLetter}
                disabled={pending}
                className={`${primary} mt-4`}
              >
                {pending ? "working…" : "generate cover letter"}
              </button>
            </div>
          )}

          <JobDescriptionFooter
            createdAt={meta.createdAt}
            model={meta.model}
            editedAt={editedAt}
            jobDescription={jobDescription}
          />
        </>
      ) : (
        <>
          {/* Same .resume-doc typography as the main PDF; padding is screen-only
              so the printed margins come from @page alone, matching <PrintResume>. */}
          <div className="resume-doc mx-auto max-w-3xl px-6 py-8 text-black print:p-0">
            {doc}
          </div>

          <JobDescriptionFooter
            createdAt={meta.createdAt}
            model={meta.model}
            editedAt={editedAt}
            jobDescription={jobDescription}
            report={report}
            clarifications={clarifications}
          />
        </>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        "rounded border px-3 py-1 text-xs font-semibold transition-colors " +
        (active
          ? "border-term-accent bg-term-accent/10 text-term-accent"
          : "border-term-border text-term-dim hover:text-term-fg")
      }
    >
      {children}
    </button>
  );
}

function JobDescriptionFooter({
  createdAt,
  model,
  editedAt,
  jobDescription,
  report,
  clarifications,
}: {
  createdAt: string;
  model: string;
  editedAt?: string;
  jobDescription: string;
  report?: TailoringReport;
  clarifications?: Clarification[];
}) {
  return (
    <div className="no-print mx-auto max-w-3xl border-t border-term-border px-6 py-6">
      <p className="mb-4 text-xs text-gray-500">
        Generated {new Date(createdAt).toLocaleString()}
        {model ? ` by ${model}` : ""}
        {editedAt ? ` · edited ${new Date(editedAt).toLocaleString()}` : ""}
      </p>
      <TailoringReportView report={report} clarifications={clarifications} />
      <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-term-dim">
        Job description this was tailored to
      </h2>
      <pre className="whitespace-pre-wrap rounded border border-term-border bg-term-panel p-4 text-xs text-term-fg">
        {jobDescription}
      </pre>
    </div>
  );
}

const STATUS_CLS: Record<TailoringReport["coverage"][number]["status"], string> = {
  covered: "border-green-600/50 text-green-700",
  partial: "border-yellow-600/50 text-yellow-700",
  gap: "border-red-600/50 text-red-700",
};

/** What this version covers, what you were asked, and what the fact check reverted. */
function TailoringReportView({
  report,
  clarifications,
}: {
  report?: TailoringReport;
  clarifications?: Clarification[];
}) {
  const answered = (clarifications ?? []).filter((c) => c.answer.trim());
  if (!report && !answered.length) return null;
  const h2 = "mb-2 text-xs font-bold uppercase tracking-wide text-term-dim";
  return (
    <div className="mb-6 space-y-6">
      {report?.warnings.length ? (
        <div className="rounded border border-yellow-600/50 bg-yellow-50 p-3 text-xs text-yellow-800">
          {report.warnings.map((w, i) => (
            <p key={i}>⚠ {w}</p>
          ))}
        </div>
      ) : null}

      {report?.coverage.length ? (
        <section>
          <h2 className={h2}>Requirement coverage</h2>
          <ul className="space-y-1.5">
            {report.coverage.map((c, i) => (
              <li key={i} className="flex items-start gap-2 text-sm text-gray-800">
                <span
                  className={
                    "mt-0.5 shrink-0 rounded border px-1.5 text-[10px] uppercase " +
                    STATUS_CLS[c.status]
                  }
                >
                  {c.status}
                </span>
                <span>
                  {c.requirement}
                  {c.note && <span className="block text-xs text-gray-500">{c.note}</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {answered.length ? (
        <section>
          <h2 className={h2}>Your answers used</h2>
          <dl className="space-y-2 text-sm">
            {answered.map((c) => (
              <div key={c.id}>
                <dt className="text-gray-500">{c.question}</dt>
                <dd className="text-gray-800">{c.answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      {report?.banked?.length ? (
        <section>
          <h2 className={h2}>Saved to your fact bank</h2>
          <p className="mb-2 text-xs text-gray-500">
            Cleaned-up versions of your answers, added to Experience as tailoring-only
            highlights. Edit them there if anything reads wrong.
          </p>
          <ul className="space-y-1 text-sm text-gray-800">
            {report.banked.map((b, i) => (
              <li key={i}>
                <span className="text-xs text-gray-500">
                  {b.role} @ {b.company}:
                </span>{" "}
                {b.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {report?.reverted.length ? (
        <section>
          <h2 className={h2}>Reverted by the fact check</h2>
          <p className="mb-2 text-xs text-gray-500">
            These rewrites added something not found in your résumé or answers, so the
            original wording was used. If a claim is true, add it to your experience (or
            answer it next time) — or edit this version by hand.
          </p>
          <ul className="space-y-2 text-sm">
            {report.reverted.map((r, i) => (
              <li key={i} className="rounded border border-gray-200 p-2">
                <p className="text-xs text-gray-500">
                  {r.role} @ {r.company} · {r.reason}
                </p>
                <p className="text-gray-500 line-through">{r.attempted}</p>
                <p className="text-gray-800">{r.kept ?? "(dropped)"}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function EditorSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 border-b border-term-border pb-1 text-xs font-bold uppercase tracking-wide text-term-fg">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * Bullets for one job in a tailored variant: edit, reorder, remove, write a
 * new one, or bring back one of the master résumé's highlights for this job
 * that the model left out.
 */
function HighlightsEditor({
  values,
  onChange,
  master,
}: {
  values: Highlight[];
  onChange: (v: Highlight[]) => void;
  master: Highlight[];
}) {
  const set = (i: number, text: string) =>
    onChange(values.map((h, j) => (j === i ? { ...h, text } : h)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= values.length) return;
    const next = [...values];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const used = new Set(values.map((h) => h.text));
  const unused = master.filter((h) => !used.has(h.text));
  const small =
    "rounded border border-term-border px-2 py-0.5 text-xs text-term-dim disabled:opacity-30";

  return (
    <div>
      <span className="mb-1 block text-xs text-term-dim">highlights</span>
      <div className="space-y-2">
        {values.map((h, i) => (
          <div key={i} className="flex gap-2">
            <textarea
              value={h.text}
              rows={2}
              onChange={(e) => set(i, e.target.value)}
              className={inputCls + " resize-y"}
            />
            <div className="flex shrink-0 flex-col gap-1 self-start">
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => move(i, -1)}
                  disabled={i === 0}
                  className={small + " hover:text-term-accent"}
                  aria-label="move up"
                >
                  ↑
                </button>
                <button
                  type="button"
                  onClick={() => move(i, 1)}
                  disabled={i === values.length - 1}
                  className={small + " hover:text-term-accent"}
                  aria-label="move down"
                >
                  ↓
                </button>
              </div>
              <button
                type="button"
                onClick={() => onChange(values.filter((_, j) => j !== i))}
                className={small + " hover:border-red-400 hover:text-red-400"}
                aria-label="remove"
              >
                ✕
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onChange([...values, { text: "" }])}
          className="rounded border border-dashed border-term-border px-2 py-1 text-xs text-term-accent hover:border-term-accent"
        >
          + new highlight
        </button>
        {unused.length > 0 && (
          <select
            value=""
            onChange={(e) => {
              const h = unused[Number(e.target.value)];
              if (h) onChange([...values, h]);
            }}
            className="max-w-full rounded border border-dashed border-term-border bg-black/30 px-2 py-1 text-xs text-term-accent outline-none focus:border-term-accent sm:max-w-sm"
            aria-label="add a highlight from your main résumé"
          >
            <option value="">+ from main résumé ({unused.length} not shown)…</option>
            {unused.map((h, i) => (
              <option key={i} value={i}>
                {h.text.length > 90 ? h.text.slice(0, 90) + "…" : h.text}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
