import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Suspense } from "react";

import { ProjectNavSkeleton } from "@/components/shell/project-nav";
import { ProjectNavBadges } from "@/components/shell/project-nav-badges";
import { loadProjectPage } from "@/server/workspace/project-page";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ projectId: string }>;
}): Promise<Metadata> {
  const { projectId } = await params;
  const { project } = await loadProjectPage(projectId);
  return {
    title: { template: `${project.name} · %s`, default: project.name },
  };
}

/** Validating here 404s the whole segment for an unknown or invisible project id. */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  await loadProjectPage(projectId);

  return (
    <>
      <Suspense fallback={<ProjectNavSkeleton />}>
        <ProjectNavBadges projectId={projectId} />
      </Suspense>
      {children}
    </>
  );
}
