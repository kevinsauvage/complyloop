export interface DoctypeFacts {
  present: boolean;
  name: string;
  publicId: string;
  systemId: string;
  compatMode: string;
}

const LEGACY_PUBLIC_IDS = [
  "-//W3C//DTD HTML 4.01//EN",
  "-//W3C//DTD HTML 4.01 Transitional//EN",
  "-//W3C//DTD HTML 4.01 Frameset//EN",
  "-//W3C//DTD XHTML 1.0 Strict//EN",
  "-//W3C//DTD XHTML 1.0 Transitional//EN",
  "-//W3C//DTD XHTML 1.0 Frameset//EN",
  "-//W3C//DTD XHTML 1.1//EN",
];

/** A reason the doctype is not valid (RGAA 8.1.2), or null. A missing doctype is 8.1.1. */
export function doctypeProblem(facts: DoctypeFacts): string | null {
  if (!facts.present) return null;
  if (facts.name.toLowerCase() !== "html") {
    return `The doctype names "${facts.name}" instead of "html".`;
  }
  const hasIds = facts.publicId !== "" || facts.systemId !== "";
  if (hasIds && facts.systemId !== "about:legacy-compat") {
    const known = LEGACY_PUBLIC_IDS.some(
      (id) => id.toLowerCase() === facts.publicId.toLowerCase(),
    );
    if (!known) return "The doctype uses an unknown public identifier.";
  }
  if (facts.compatMode === "BackCompat") {
    return "The doctype puts the browser in quirks mode.";
  }
  return null;
}
