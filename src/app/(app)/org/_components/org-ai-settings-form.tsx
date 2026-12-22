"use client";

import {
  type FormEvent,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import {
  AI_PROVIDER_INFO,
  AI_PROVIDERS,
  type AiProvider,
} from "@/ai/providers";
import { nativeSelectClass } from "@/components/forms/form-classes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { initialActionState } from "@/core/actions/action-state";
import { useActionToast } from "@/hooks/use-action-toast";
import { saveOrgAiConfigAction } from "@/server/actions/org-ai";
import type { AiStatus } from "@/server/ai/types";

/** Never pre-fills the key: only its last four characters are shown, and blank keeps it. */
export function OrgAiSettingsForm({
  orgId,
  status,
}: {
  orgId: string;
  status: AiStatus;
}) {
  const formId = useId();
  const providerId = `${formId}-provider`;
  const providerHintId = `${formId}-provider-hint`;
  const keyId = `${formId}-key`;
  const keyHintId = `${formId}-key-hint`;
  const modelId = `${formId}-model`;
  const modelHintId = `${formId}-model-hint`;

  const [state, formAction, pending] = useActionState(
    saveOrgAiConfigAction,
    initialActionState,
  );
  useActionToast(state, pending);

  const stored = status.source === "org" ? status : null;
  const [provider, setProvider] = useState<AiProvider>(
    stored?.provider ?? "gateway",
  );
  const [model, setModel] = useState(stored?.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (pending || state.ok || !state.message) return;
    errorRef.current?.focus();
  }, [pending, state]);

  // Once stored, the plaintext key has no reason to stay in browser memory.
  const [savedState, setSavedState] = useState(state);
  if (state !== savedState) {
    setSavedState(state);
    if (state.ok) setApiKey("");
  }

  const info = AI_PROVIDER_INFO[provider];
  const keepsStoredKey = stored?.provider === provider;

  // A key or model id typed for one provider must not be sent to another.
  function changeProvider(next: AiProvider) {
    setProvider(next);
    setApiKey("");
    setModel(stored?.provider === next ? (stored.model ?? "") : "");
  }

  // React resets a form after its `action`, which would show another provider than the state holds.
  function submitWithoutReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <form
      action={formAction}
      onSubmit={submitWithoutReset}
      className="flex flex-col gap-5"
    >
      <input type="hidden" name="orgId" value={orgId} />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={providerId}>Provider</Label>
        <select
          id={providerId}
          name="provider"
          value={provider}
          onChange={(event) => {
            const next = AI_PROVIDERS.find((id) => id === event.target.value);
            if (next) changeProvider(next);
          }}
          className={nativeSelectClass}
          aria-describedby={providerHintId}
        >
          {AI_PROVIDERS.map((id) => (
            <option key={id} value={id}>
              {AI_PROVIDER_INFO[id].label}
            </option>
          ))}
        </select>
        <p id={providerHintId} className="text-xs text-muted-foreground">
          {info.dataNote}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={keyId}>{info.label} API key</Label>
        <Input
          id={keyId}
          name="apiKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required={!keepsStoredKey}
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={
            keepsStoredKey && stored.keyLast4
              ? `••••${stored.keyLast4} (leave blank to keep)`
              : `Paste your ${info.label} API key`
          }
          aria-describedby={keyHintId}
        />
        <p id={keyHintId} className="text-xs text-muted-foreground">
          Stored encrypted and never shown again. Set a spend limit in your{" "}
          {info.label} account.
          {keepsStoredKey ? " Leave blank to keep the stored key." : null}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={modelId}>Model</Label>
        <Input
          id={modelId}
          name="model"
          required
          autoComplete="off"
          spellCheck={false}
          value={model}
          onChange={(event) => setModel(event.target.value)}
          placeholder={info.modelExample}
          className="font-mono"
          aria-describedby={modelHintId}
        />
        <p id={modelHintId} className="text-xs text-muted-foreground">
          A {info.label} model id that supports structured output.
        </p>
      </div>

      <div className="flex flex-col items-start gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Validating…" : "Save AI settings"}
        </Button>
        {!pending && state.message && !state.ok ? (
          <p
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="text-sm text-destructive outline-none"
          >
            {state.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}
