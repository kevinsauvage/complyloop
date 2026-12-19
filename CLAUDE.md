@AGENTS.md

The enforceable rules live in `.cursor/rules/*.mdc`. Read the rule file that matches the area you are about to
change (domain model, server, UI, analysis engine, AI features, TypeScript, code quality) before editing.

## Project stage: pre-launch, local development only

ComplyLoop has **no users and no production data**. It is developed and run locally by one person. Do not reason as if
it were live.

- No backward-compatibility, rollout, feature-flag, staged "warning first" or user-impact argument for changing
  behaviour, contracts, check results, wording or the schema. Change it directly and re-run assessments.
- Old local assessments and rows are disposable; re-run them instead of migrating around them.
- What still matters: correctness and trust of results (no unchecked "passed", no false failures), because that is the
  product, and the ask-first rules in `AGENTS.md` (`drizzle/`, `src/core/`, the analysis contract).
- Reputation and launch risk only apply once the user says a launch is near. Until then, drop that framing from plans,
  trade-offs and recommendations, and say so if a document still uses it.

## Do what is right, not what is small

The amount of work is never a reason to choose, cut or defer something. If the correct solution is large, do all of
it. Do not pick the cheaper option, a "phase 1 only", a partial fix, or a shortcut because it is less work, and do not
rank or recommend options by effort. Recommend and build what the project actually needs. This overrides a general
preference for the smallest diff (for example the `ponytail` skill): never leave a required part undone to keep a
change small. Still avoid unrequested extras; "needed" is decided by correctness and the product, not by effort.
