"use client";
// Simple or Pro, for the page once it runs: reading the choice, changing it, and hearing it change (./mode.ts has
// the rule and the script that says it before the first paint).
import { useSyncExternalStore } from "react";
import { MODE_KEY, isMode, type Mode } from "./mode";

const heard = new Set<() => void>();
function read(): Mode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return isMode(v) ? v : "simple";
  } catch {
    // (a browser that refuses storage: what the page was last told)
    return document.documentElement.dataset.mode === "pro" ? "pro" : "simple";
  }
}

export function setMode(mode: Mode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {}
  const root = document.documentElement;
  if (mode === "pro") root.dataset.mode = "pro";
  else delete root.dataset.mode;
  heard.forEach((f) => f());
}

function subscribe(f: () => void) {
  heard.add(f);
  // (another tab of this browser changed it)
  const onStorage = (e: StorageEvent) => {
    if (e.key === MODE_KEY) f();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    heard.delete(f);
    window.removeEventListener("storage", onStorage);
  };
}

/** the mode, for a component. The server and the first render say "simple"; the browser's own answer follows at once. */
export function useMode(): Mode {
  return useSyncExternalStore(subscribe, read, () => "simple");
}
