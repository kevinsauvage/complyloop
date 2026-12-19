"use client";

import { AppErrorCard } from "@/components/shell/app-error-card";

export default function AssessmentsError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <AppErrorCard
      error={error}
      onReset={retry}
      reportTag="assessments_error_boundary"
      title="Assessments couldn't load"
      description="The assessment history could not be loaded. Running scans are not affected — try again."
    />
  );
}
