import { useWorkerPool } from "@pierre/diffs/react";
import type { WorkerPoolManager } from "@pierre/diffs/worker";
import { useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { fakeTimers, render } from "../../test/render";
import { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";

function Ready({ onReady }: { onReady: (pool: WorkerPoolManager) => void }) {
  const pool = useWorkerPool();
  useEffect(() => {
    if (pool) onReady(pool);
  }, [onReady, pool]);
  return null;
}

it("[control:sync-fix-53262-warm] shares workers across a short review break and releases them after the last view closes", async () => {
  const first = Promise.withResolvers<WorkerPoolManager>();
  await using initial = await render(
    <DiffWorkerPoolProvider>
      <Ready onReady={first.resolve} />
    </DiffWorkerPoolProvider>,
  );
  const pool = await first.promise;
  expect(pool.getStats().workersFailed).toBe(false);
  const workers = pool.getStats().totalWorkers;
  expect(workers).toBeGreaterThanOrEqual(2);
  using _timers = fakeTimers();
  await initial.unmount();
  vi.advanceTimersByTime(45_000);
  expect(pool.getStats().totalWorkers).toBe(workers);
  const second = Promise.withResolvers<WorkerPoolManager>();
  await using reopened = await render(
    <DiffWorkerPoolProvider>
      <Ready onReady={second.resolve} />
    </DiffWorkerPoolProvider>,
  );
  expect(await second.promise).toBe(pool);
  vi.advanceTimersByTime(120_000);
  expect(pool.getStats().totalWorkers).toBe(workers);
  await reopened.unmount();
  vi.advanceTimersByTime(120_000);
  expect(pool.getStats().totalWorkers).toBe(0);
});
