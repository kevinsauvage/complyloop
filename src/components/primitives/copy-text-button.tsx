"use client";

import { Check, ClipboardList, Copy, Link2, Sparkles } from "lucide-react";

import { useCopy } from "@/components/primitives/use-copy";
import { Button } from "@/components/ui/button";

const ICONS = {
  ai: Sparkles,
  summary: ClipboardList,
  link: Link2,
  copy: Copy,
} as const;

/** `path` resolves against the browser origin at click time: there is no configured public app URL. */
export function CopyTextButton({
  label,
  icon,
  description,
  iconOnly = false,
  size,
  ...source
}: {
  label: string;
  icon: keyof typeof ICONS;
  description?: string;
  iconOnly?: boolean;
  size?: "icon-sm" | "icon-xs";
} & ({ text: string; path?: never } | { path: string; text?: never })) {
  const text =
    source.path !== undefined
      ? typeof window === "undefined"
        ? source.path
        : new URL(source.path, window.location.origin).href
      : source.text;
  const { status, copied, copy } = useCopy(text);
  const announcement =
    status === "copied" ? "Copied" : status === "error" ? "Could not copy" : "";
  const Icon = copied ? Check : ICONS[icon];
  const accessibleName = description ? `${label}: ${description}` : label;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size={iconOnly ? (size ?? "icon-sm") : "sm"}
        onClick={copy}
        aria-label={iconOnly || description ? accessibleName : undefined}
        title={iconOnly ? label : undefined}
      >
        <Icon data-icon="inline-start" aria-hidden />
        {iconOnly ? null : label}
      </Button>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}
