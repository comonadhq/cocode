import * as NodeOS from "node:os";

// Vitest defaults to half the available cores in watch mode. Setting eight workers
// on smaller hosts could increase concurrency.
export const testWorkerLimit = (cores = NodeOS.availableParallelism()) =>
  cores >= 16 ? { maxWorkers: 8 } : {};
