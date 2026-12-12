// Visitor counting with GoatCounter's official script: OFF in this build. The count this code was written
// for belongs to another site, so nothing is sent anywhere until this app has a GoatCounter site of its own. To turn
// it on, set GOATCOUNTER_ENDPOINT to that site's count address ("https://<code>.goatcounter.com/count"). It then
// counts on the production deployment only: not on a local server, not on a Vercel preview (VERCEL_ENV, set at build
// time on Vercel; unset elsewhere). No cookies, no personal data.

/** where the official script would send a page view; null: counting is off */
export const GOATCOUNTER_ENDPOINT: string | null = null;
/** GoatCounter's official counting script */
export const GOATCOUNTER_SCRIPT = "https://gc.zgo.at/count.js";

/** whether this deployment counts its visitors: only with a site to count into, and only in production */
export const countsVisits = (
  vercelEnv: string | undefined,
  endpoint: string | null = GOATCOUNTER_ENDPOINT,
): endpoint is string => endpoint !== null && vercelEnv === "production";
