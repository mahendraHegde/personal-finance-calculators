// Spacing requests to a free service: each request takes the next slot, at least `gapMs` after
// the one before, across every caller sharing the pacer (reads running at the same time queue
// up). A clock set back never stalls it: no wait is ever longer than one gap.

export interface Pacer {
  readonly gapMs: number;
  /** When the last request went out (ms, by `clock`). */
  last: number;
  clock: () => number;
  queue: Promise<void>;
}

export const createPacer = (gapMs: number, clock: () => number = () => Date.now()): Pacer => ({
  gapMs,
  last: Number.NEGATIVE_INFINITY,
  clock,
  queue: Promise.resolve(),
});

/** Wait for the next slot. */
export function nextSlot(pace: Pacer, wait: (ms: number) => Promise<void>): Promise<void> {
  const slot = pace.queue.then(async () => {
    const gap = Math.min(pace.last + pace.gapMs - pace.clock(), pace.gapMs);
    if (gap > 0) await wait(gap);
    pace.last = pace.clock();
  });
  pace.queue = slot.catch(() => {});
  return slot;
}
