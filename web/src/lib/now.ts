"use client";
import { useEffect, useState } from "react";

/** The time, refreshed every second. 0 before mount (so the server and the first client render agree). */
export function useNow(): number {
  const [wall, setWall] = useState(0);
  useEffect(() => {
    setWall(Date.now());
    const t = setInterval(() => setWall(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return wall;
}
