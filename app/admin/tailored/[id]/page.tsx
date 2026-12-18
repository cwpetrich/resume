import { notFound, redirect } from "next/navigation";
import { getCurrentSession } from "@/lib/auth";
import { getResumeData, getTailoredResume } from "@/lib/resume";
import { sortJobsLikeMaster } from "@/lib/tailorPlan";
import TailoredResumeEditor from "@/components/admin/TailoredResumeEditor";

export const metadata = { title: "Tailored résumé", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function TailoredResumePage({
  params,
}: {
  params: { id: string };
}) {
  if (!(await getCurrentSession())) redirect("/login");

  const record = getTailoredResume(params.id);
  if (!record) notFound();

  const data = getResumeData();

  // Records generated before job order was pinned may be out of order; fix
  // them on read. A hand-edited record keeps exactly the order it was saved in.
  const experience = record.editedAt
    ? record.experience
    : sortJobsLikeMaster(data.experience, record.experience);

  return (
    <TailoredResumeEditor
      id={record.id}
      initial={{
        label: record.label,
        summary: record.summary,
        skills: record.skills,
        experience,
        coverLetter: record.coverLetter,
      }}
      masterExperience={data.experience}
      profile={data.profile}
      socials={data.socials}
      education={data.education}
      jobDescription={record.jobDescription}
      clarifications={record.clarifications}
      report={record.report}
      meta={{
        createdAt: record.createdAt,
        model: record.model,
        editedAt: record.editedAt,
      }}
    />
  );
}
