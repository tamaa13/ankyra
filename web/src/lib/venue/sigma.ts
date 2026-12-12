"use client";
// σ per asset for the mock venue: the fallback values until /api/sigma answers, then its estimate, refreshed hourly.

import { useSyncExternalStore } from "react";
import { FALLBACK_SIGMA, type Asset } from "@/lib/engine/params";

export type Sigma = Record<Asset, number> & { estimated: boolean };

let state: Sigma = { ...FALLBACK_SIGMA, estimated: false };
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

async function load() {
  try {
    const r = await fetch("/api/sigma");
    if (!r.ok) return;
    const j = (await r.json()) as { SOL: { sigma: number }; BTC: { sigma: number } };
    if (!(j.SOL?.sigma > 0) || !(j.BTC?.sigma > 0)) return;
    state = { SOL: j.SOL.sigma, BTC: j.BTC.sigma, estimated: true };
    subs.forEach((f) => f());
  } catch {}
}

export function subscribeSigma(f: () => void) {
  subs.add(f);
  if (!timer) {
    void load();
    timer = setInterval(load, 3600_000);
  }
  return () => {
    subs.delete(f);
    if (!subs.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}
export const getSigma = () => state;
const SERVER: Sigma = { ...FALLBACK_SIGMA, estimated: false };
export const useSigma = () => useSyncExternalStore(subscribeSigma, getSigma, () => SERVER);
