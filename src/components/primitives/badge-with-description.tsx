import type { ReactElement } from "react";

export function BadgeWithDescription({
  description,
  children,
}: {
  description: string;
  children: ReactElement;
}) {
  // Native `title`, not a Radix tooltip: works without JS and for keyboards; sr-only text stays in the tree.
  return (
    <span className="inline-flex cursor-help" title={description}>
      {children}
      <span className="sr-only">: {description}</span>
    </span>
  );
}
