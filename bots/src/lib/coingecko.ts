/**
 * CoinGecko REST client: the price source of the push oracle (src/pusher) and of σ (src/vol).
 *   GET {base}/simple/price?ids=solana,bitcoin&vs_currencies=usd&include_last_updated_at=true&precision=full
 *       -> { "solana": { "usd": 187.12, "last_updated_at": 1765465200 }, "bitcoin": { ... } }
 *   GET {base}/coins/{id}/market_chart?vs_currency=usd&days=30 -> { "prices": [[ms, usd], ...] } (hourly for 2–90 days)
 * Key (optional): COINGECKO_API_KEY, or the file COINGECKO_API_KEY_FILE (the hackathon's Analyst key: a Pro key, so
 * the plan defaults to pro), sent as x-cg-pro-api-key on pro-api.coingecko.com (COINGECKO_API_PLAN=pro) or as
 * x-cg-demo-api-key on api.coingecko.com (demo). After COINGECKO_API_KEY_EXPIRES (ISO time) the key is not used.
 * Without a key: the public endpoint, no header. The pusher falls back to the public endpoint by itself when the
 * key is refused (src/pusher/source.ts). The key is registered as a secret (never logged). HTTP 429 (and 502/503/504) and a
 * failed request (network error or timeout) are retried with backoff: Retry-After when CoinGecko sends it, else exponential
 * from 2 s, capped at 60 s. Other HTTP errors (401, 403, ...) and a malformed body are not.
 */
import type { Asset } from "@ankyra/shared";
import { existsSync, readFileSync } from "node:fs";
import { errMsg, registerSecret } from "./log.ts";

export const CG_IDS: Record<Asset, string> = { SOL: "solana", BTC: "bitcoin" };

export interface CgConfig {
  base: string;
  headers: Record<string, string>;
  plan: "public" | "demo" | "pro";
  /** A key was configured but its expiry (COINGECKO_API_KEY_EXPIRES) has passed: this config is the public one. */
  expired?: boolean;
  /** The key's expiry, unix ms (when set). */
  expiresAt?: number;
}

/** The public, keyless endpoint (the pusher's fallback). */
export const publicCgConfig = (): CgConfig => ({
  base: "https://api.coingecko.com/api/v3",
  headers: { accept: "application/json" },
  plan: "public",
});

export function cgConfig(env: NodeJS.ProcessEnv = process.env, nowMs = Date.now()): CgConfig {
  const file = env.COINGECKO_API_KEY_FILE?.trim();
  const fromFile = !env.COINGECKO_API_KEY?.trim() && !!file && existsSync(file);
  let key = env.COINGECKO_API_KEY?.trim() || (fromFile ? readFileSync(file!, "utf8").trim() : "");
  if (key) registerSecret(key);
  const exp = env.COINGECKO_API_KEY_EXPIRES ? Date.parse(env.COINGECKO_API_KEY_EXPIRES) : Number.NaN;
  const expiresAt = Number.isFinite(exp) ? exp : undefined;
  if (key && expiresAt !== undefined && nowMs > expiresAt) return { ...publicCgConfig(), expired: true, expiresAt };
  const plan = !key
    ? "public"
    : env.COINGECKO_API_PLAN === "pro" || (fromFile && env.COINGECKO_API_PLAN !== "demo")
      ? "pro"
      : "demo";
  const base =
    env.COINGECKO_BASE_URL?.replace(/\/+$/, "") ??
    (plan === "pro" ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3");
  const headers: Record<string, string> = { accept: "application/json" };
  if (key) headers[plan === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key"] = key;
  return { base, headers, plan, ...(key && expiresAt !== undefined ? { expiresAt } : {}) };
}

/** A CoinGecko HTTP error (the status, never the request headers). */
export class CgHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export class CgRateLimited extends CgHttpError {
  readonly attempts: number;
  constructor(attempts: number) {
    super(429, `CoinGecko rate limit: HTTP 429 after ${attempts} attempts`);
    this.attempts = attempts;
  }
}

export interface CgDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  config?: CgConfig;
  /** Retries after the first attempt (default 4: ~2+4+8+16 s without Retry-After). */
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  /** status 0: the request itself failed (network error or timeout); `error` then says why. */
  onRetry?: (info: { attempt: number; status: number; delayMs: number; error?: string }) => void;
  nowMs?: () => number;
}

const RETRY_STATUS = new Set([429, 502, 503, 504]);

/** Delay before retry number `attempt` (0-based): Retry-After (seconds or HTTP date) if present, else exponential. */
export function backoffMs(
  attempt: number,
  retryAfter: string | null,
  base = 2000,
  max = 60_000,
  nowMs = Date.now(),
): number {
  if (retryAfter) {
    const s = Number(retryAfter);
    if (Number.isFinite(s) && s >= 0) return Math.min(max, Math.ceil(s * 1000));
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.min(max, Math.max(0, at - nowMs));
  }
  return Math.min(max, base * 2 ** attempt);
}

export async function cgGet<T>(path: string, params: Record<string, string>, deps: CgDeps = {}): Promise<T> {
  const cfg = deps.config ?? cgConfig();
  const f = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxRetries = deps.maxRetries ?? 4;
  const url = `${cfg.base}${path}?${new URLSearchParams(params).toString()}`;
  for (let attempt = 0; ; attempt++) {
    let res: Response | undefined;
    let failed: unknown;
    try {
      res = await f(url, { headers: cfg.headers, signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000) });
    } catch (e) {
      failed = e; // a network error or the timeout: retried like a 429/5xx (a one-off socket failure is common)
    }
    if (!res || RETRY_STATUS.has(res.status)) {
      if (attempt >= maxRetries) {
        if (!res) throw failed;
        if (res.status === 429) throw new CgRateLimited(attempt + 1);
        throw new CgHttpError(res.status, `CoinGecko ${path}: HTTP ${res.status} after ${attempt + 1} attempts`);
      }
      const delayMs = backoffMs(
        attempt,
        res?.headers.get("retry-after") ?? null,
        deps.baseDelayMs,
        deps.maxDelayMs,
        deps.nowMs?.() ?? Date.now(),
      );
      deps.onRetry?.({
        attempt: attempt + 1,
        status: res?.status ?? 0,
        delayMs,
        ...(res ? {} : { error: errMsg(failed) }),
      });
      await sleep(delayMs);
      continue;
    }
    if (!res.ok) throw new CgHttpError(res.status, `CoinGecko ${path}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }
}

export interface CgPrice {
  /** USD. */
  price: number;
  /** CoinGecko's last_updated_at, unix seconds. */
  lastUpdatedAt: number;
}

/** One call for all assets. An asset whose row is missing or malformed is left out (the caller logs it). */
export async function simplePrices(
  assets: readonly Asset[],
  deps: CgDeps = {},
): Promise<Partial<Record<Asset, CgPrice>>> {
  const body = await cgGet<Record<string, { usd?: unknown; last_updated_at?: unknown }>>(
    "/simple/price",
    {
      ids: assets.map((a) => CG_IDS[a]).join(","),
      vs_currencies: "usd",
      include_last_updated_at: "true",
      precision: "full",
    },
    deps,
  );
  const out: Partial<Record<Asset, CgPrice>> = {};
  for (const a of assets) {
    const row = body?.[CG_IDS[a]];
    const price = Number(row?.usd);
    const t = Number(row?.last_updated_at);
    if (Number.isFinite(price) && price > 0 && Number.isInteger(t) && t > 0) out[a] = { price, lastUpdatedAt: t };
  }
  return out;
}

/** Hourly prices for the last `days` days (2–90: CoinGecko returns hourly points), oldest first. */
export async function hourlyCloses(
  asset: Asset,
  days: number,
  deps: CgDeps = {},
): Promise<{ closes: number[]; url: string }> {
  const path = `/coins/${CG_IDS[asset]}/market_chart`;
  const body = await cgGet<{ prices?: Array<[number, number]> }>(
    path,
    { vs_currency: "usd", days: String(days) },
    deps,
  );
  const closes = (body.prices ?? []).map((p) => Number(p[1])).filter((x) => Number.isFinite(x) && x > 0);
  return { closes, url: `${(deps.config ?? cgConfig()).base}${path}?vs_currency=usd&days=${days}` };
}
