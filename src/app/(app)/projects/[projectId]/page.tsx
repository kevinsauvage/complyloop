import { redirect } from "next/navigation";

import { projectPath } from "@/core/routes";

export default async function ProjectRootPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  redirect(projectPath(projectId, "dashboard"));
}
