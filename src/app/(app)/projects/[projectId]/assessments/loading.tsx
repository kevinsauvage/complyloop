import { RouteLoadingStatus } from "@/components/primitives/loading-placeholders";

export default function AssessmentsLoading() {
  return (
    <RouteLoadingStatus
      label="Loading assessments"
      steps={["Loading assessments…", "Preparing view…"]}
    />
  );
}
