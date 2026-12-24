import type { RunEvent } from "./types.js";

/** Ends a run that has worked for `limit`. The clock stops while an approval is open. */
export function activeTime(limit: number, end: () => void) {
  const waiting = new Set<string>();
  let left = limit,
    since = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    since = performance.now();
    timer = setTimeout(end, left);
  };
  const stop = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    left = Math.max(0, left - (performance.now() - since));
  };
  run();
  return {
    observe(event: RunEvent) {
      if (event.type === "approval.requested") {
        waiting.add(event.approval.approvalId);
        stop();
      } else if (
        event.type === "approval.resolved" &&
        waiting.delete(event.resolution.approvalId) &&
        !waiting.size
      )
        run();
    },
    stop,
  };
}
