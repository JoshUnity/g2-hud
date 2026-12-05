import { resolve } from "node:path";

/**
 * One write at a time per vault file. Every read-merge-write of a note runs through `serialized`,
 * so two writers on the same note (a capture and a meeting, or a meeting and a web lookup) cannot
 * both read the old text and have the second write drop the first one's lines.
 * A failed task does not block the tasks queued after it.
 */

const tails = new Map<string, Promise<unknown>>();

/** Runs `task` after every earlier task on the same file has settled. Resolves or rejects with the task's own result. */
export function serialized<T>(path: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(path);
  const previous = tails.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.catch(() => undefined);
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

/** How many files have a write queued or running (for tests). */
export const queuedFiles = (): number => tails.size;
