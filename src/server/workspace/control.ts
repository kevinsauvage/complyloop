import "server-only";

import { shippedCatalog } from "@complyloop/analysis-core/catalog/catalog";
import type { Control } from "@complyloop/analysis-core/contract/project-types";
import { PublicError } from "@complyloop/analysis-core/contract/public-error";

export function controlById(controlId: string): Control {
  const control = shippedCatalog().controls.find(
    (candidate) => candidate.id === controlId,
  );
  if (!control) throw new PublicError("Unknown control.");
  return control;
}
