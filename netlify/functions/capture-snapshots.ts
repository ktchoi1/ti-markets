import type { Config } from "@netlify/functions";
import { captureDueSnapshots } from "../../lib/research/snapshots";

export default async () => {
  const result = await captureDueSnapshots();
  console.log("Scheduled market snapshots completed", result);
  return new Response(null, { status: 204 });
};

// Scheduled functions run only for published deploys. Use Netlify's "Run now"
// control to verify this function on a staging deploy before going live.
export const config: Config = {
  schedule: "*/5 * * * *",
};
