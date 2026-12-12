// A read shared by every request a server instance serves: one call upstream at a time, its answer kept for a while,
// so a route that every open page polls costs its source the same whatever the traffic.

export type Kept<T> = { at: number; value: T };

/** `read` again only once its last answer is older than `life(answer)` ms, and never twice at once. When a read
 *  fails, the last answer is kept and the failure returned beside it: the route decides what an older answer is worth */
export function memo<T>(
  read: () => Promise<T>,
  life: (value: T) => number,
): () => Promise<{ last: Kept<T> | null; error: unknown }> {
  let last: Kept<T> | null = null;
  let pending: Promise<T> | null = null;
  return async () => {
    if (last && Date.now() - last.at <= life(last.value)) return { last, error: null };
    pending ??= read().finally(() => {
      pending = null;
    });
    try {
      last = { at: Date.now(), value: await pending };
      return { last, error: null };
    } catch (error) {
      return { last, error };
    }
  };
}
