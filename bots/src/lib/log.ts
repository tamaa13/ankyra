/** One JSON object per line on stdout/stderr, so runs can be grepped and kept as proof. */
type Level = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(msg: string, data?: Record<string, unknown>): void;
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Secrets (e.g. an RPC URL with an API key) are scrubbed from every log line and error message. */
const secrets = new Set<string>();
export function registerSecret(s: string): void {
  if (s.length >= 8) secrets.add(s);
}
export function redact(text: string): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join("<redacted>");
  return out.replace(/(api[-_]?key=)[^&\s"']+/gi, "$1<redacted>");
}

export function logger(service: string): Logger {
  const min = ORDER[(process.env.LOG_LEVEL as Level) ?? "info"] ?? 20;
  const emit = (level: Level, msg: string, data?: Record<string, unknown>) => {
    if (ORDER[level] < min) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), svc: service, level, msg, ...data }, (_k, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    (level === "error" || level === "warn" ? process.stderr : process.stdout).write(redact(line) + "\n");
  };
  return {
    debug: (m, d) => emit("debug", m, d),
    info: (m, d) => emit("info", m, d),
    warn: (m, d) => emit("warn", m, d),
    error: (m, d) => emit("error", m, d),
  };
}

/** An error's message with its cause (fetch only says "fetch failed"; the cause has the code and address), redacted. */
export function errMsg(e: unknown): string {
  if (!(e instanceof Error)) return redact(String(e));
  return redact(e.cause === undefined ? e.message : `${e.message} (cause: ${causeText(e.cause)})`);
}

type NetError = Error & { code?: string; address?: string; port?: number };
function causeText(c: unknown): string {
  if (!(c instanceof Error)) return String(c);
  const one = (x: NetError) =>
    x.address !== undefined
      ? `${x.code ?? x.name} ${x.address}:${x.port}`
      : [x.code, x.message].filter(Boolean).join(": ");
  // a dual-stack connect that failed on every address (IPv6 and IPv4) is one AggregateError of the attempts
  return c instanceof AggregateError && c.errors.length
    ? c.errors.map((x) => (x instanceof Error ? one(x) : String(x))).join(", ")
    : one(c);
}
