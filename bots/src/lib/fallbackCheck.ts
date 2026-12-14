/**
 * What keeps the deployment usable, checked as a whole (a fallback once ran without vol: σ went stale and protected
 * users could not add risk). Every default service must be running, and the program's freshness limits must hold:
 * oracle no older than Config.max_oracle_age_sec, σ no older than the 6 h the program allows.
 */
export interface FallbackInput {
  services: Array<{ name: string; running: boolean }>;
  oracleAgeSec: Record<string, number>;
  maxOracleAgeSec: number;
  sigmaAgeSec: Record<string, number | null>;
  maxSigmaAgeSec: number;
}

export function fallbackProblems(i: FallbackInput): string[] {
  const out: string[] = [];
  for (const s of i.services) if (!s.running) out.push(`${s.name} is not running`);
  for (const [a, age] of Object.entries(i.oracleAgeSec))
    if (age > i.maxOracleAgeSec) out.push(`${a} oracle is ${age} s old (max ${i.maxOracleAgeSec} s)`);
  for (const [a, age] of Object.entries(i.sigmaAgeSec))
    if (age === null || age > i.maxSigmaAgeSec)
      out.push(`${a} σ is ${age === null ? "never set" : `${age} s old`} (max ${i.maxSigmaAgeSec} s)`);
  return out;
}
