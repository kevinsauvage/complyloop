import "server-only";

import { cache } from "react";

import type { Project } from "@complyloop/analysis-core/contract/project-types";
import { getDrizzle } from "@complyloop/db/postgres";
import {
  countNavAttentionForProject,
  type NavAttentionCounts,
} from "@complyloop/db/repo/nav-attention";

import { scopedControlIds } from "../workspace/project-scope";

export type { NavAttentionCounts };

/** Memoized per request on the `Project` instance: shell badges and the dashboard total are one query. */
export const navAttentionForProject = cache(
  async (project: Project): Promise<NavAttentionCounts> => {
    const controlIds = scopedControlIds(project);
    return countNavAttentionForProject(
      await getDrizzle(),
      project.id,
      controlIds ? [...controlIds] : undefined,
    );
  },
);
