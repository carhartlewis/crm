import { Effect } from "effect";
import type { ScanJobsService } from "./scan-jobs.ts";

/** `ScanJobs` in memory for tests: it records the queued scans and starts no worker. */
export function memoryScanJobs() {
  const queued: string[] = [];

  const jobs: ScanJobsService = {
    scan: (scanId) =>
      Effect.sync(() => {
        queued.push(scanId);
      }),
    work: () => Effect.void,
  };

  return { jobs, queued };
}
