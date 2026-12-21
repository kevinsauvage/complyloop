"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";

import type { ActionState } from "@/core/actions/action-state";

/** Every Sonner call goes through this module. */
export function announceResult(ok: boolean, message: string): void {
  if (ok) toast.success(message);
  else toast.error(message);
}

/**
 * Toasts when `pending` flips true → false; errors belong inline. `toastErrors` only for
 * fire-and-forget actions with no error slot.
 */
export function useActionToast(
  state: ActionState,
  pending = false,
  options?: {
    successDuration?: number;
    successAction?: { label: string; onClick: () => void } | null;
    toastErrors?: boolean;
  },
): void {
  const {
    successDuration = 4_000,
    successAction,
    toastErrors = false,
  } = options ?? {};
  const wasPending = useRef(false);

  useEffect(() => {
    const finished = wasPending.current && !pending;
    wasPending.current = pending;
    if (!finished || !state.message) return;

    if (!state.ok) {
      if (toastErrors) toast.error(state.message, { duration: 8_000 });
      return;
    }
    toast.success(state.message, {
      duration: successDuration,
      ...(successAction ? { action: successAction } : {}),
    });
  }, [
    pending,
    state.ok,
    state.message,
    successDuration,
    successAction,
    toastErrors,
  ]);
}
