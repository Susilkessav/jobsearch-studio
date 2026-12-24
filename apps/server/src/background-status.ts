export const backgroundStatus = {
  lane: {lastSuccess: null as number | null, lastFailure: null as number | null, error: null as string | null},
  queue: {lastMs: null as number | null, maxMs: 0, samples: 0},
};

export function timedQueue(check: () => void) {
  const start = performance.now();
  try { check(); }
  finally {
    const {queue} = backgroundStatus;
    queue.lastMs = Math.round(performance.now() - start);
    queue.maxMs = Math.max(queue.maxMs, queue.lastMs);
    queue.samples++;
  }
}

export async function checkLane(check: () => Promise<unknown>) {
  const {lane} = backgroundStatus;
  try {
    await check();
    lane.lastSuccess = Date.now();
    lane.error = null;
  } catch (error) {
    lane.lastFailure = Date.now();
    lane.error = error instanceof Error ? error.message.slice(0, 300) : 'The lane check failed.';
  }
}
