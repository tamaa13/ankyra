// One write at a time. A second click while a transaction is on its way must not become a second order: the button is
// disabled from the click (components), and this is the backstop under it, in the client every page uses.

export class BusyError extends Error {
  constructor() {
    super("The previous action is still on its way. Wait for it to finish.");
    this.name = "BusyError";
  }
}

/** Wrap the write methods of a client so that only one runs at a time; a call made meanwhile is refused, not queued. */
export function exclusive<T extends object>(client: T, methods: readonly (keyof T)[]): T {
  let writing = false;
  const out = Object.create(client) as T;
  for (const m of methods) {
    const f = client[m] as unknown as (...a: unknown[]) => Promise<unknown>;
    (out as Record<keyof T, unknown>)[m] = async (...a: unknown[]) => {
      if (writing) throw new BusyError();
      writing = true;
      try {
        return await f.apply(client, a);
      } finally {
        writing = false;
      }
    };
  }
  return out;
}
