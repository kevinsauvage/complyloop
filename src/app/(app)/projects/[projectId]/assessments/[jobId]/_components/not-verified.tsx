import { ChevronRight } from "lucide-react";

export interface NotVerifiedGroup {
  theme: string;
  requirements: Array<{ id: string; code: string; title: string }>;
}

/** The project's current statuses, not this run's: they are what stands now. */
export function NotVerified({ groups }: { groups: NotVerifiedGroup[] }) {
  const total = groups.reduce((sum, g) => sum + g.requirements.length, 0);
  if (total === 0) return null;
  return (
    <div className="surface-panel rounded-xl p-4 sm:p-5">
      <details className="group">
        <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-semibold">
          <ChevronRight
            className="size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
            aria-hidden
          />
          Not verified ({total})
        </summary>
        <p className="mt-2 text-xs text-muted-foreground">
          Requirements that currently have neither a pass nor a failure. Some
          have no automated test; others could not be confirmed on this setup.
        </p>
        {groups.map((group) => (
          <section key={group.theme} className="mt-3">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {group.theme}
            </h3>
            <ul className="mt-1">
              {group.requirements.map((requirement) => (
                <li key={requirement.id} className="py-0.5 text-sm">
                  {requirement.title}
                  <span className="font-mono text-xs text-muted-foreground">
                    {" · "}
                    {requirement.code}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </details>
    </div>
  );
}
