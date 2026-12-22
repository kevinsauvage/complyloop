import { handleSchedule } from "@vercel/schedules";

import { sweepMissedPushes } from "@/server/github/catch-up";
import { reportEvent } from "@/server/observability";

export const maxDuration = 300;

/** Private on Vercel: `vercel.json` makes it reachable by the scheduler only. */
export const POST = handleSchedule(async () => {
  reportEvent("missed push sweep finished", {
    code: "catch_up_finished",
    ...(await sweepMissedPushes()),
  });
});
