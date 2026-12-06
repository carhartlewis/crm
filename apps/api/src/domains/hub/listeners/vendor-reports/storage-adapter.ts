import { storeCall } from "../../../../platform/failures.ts";
import type { StoredFile } from "../../../compliance/files.ts";

/** The report's file and the Redis cache of readings, for `vendor-reports` (spec 8.6). */

export interface ReadingCache {
  readonly get: (key: string) => Promise<string | null>;
  readonly set: (key: string, value: string, ttlSeconds: number) => Promise<void>;
}

export interface ReportFiles {
  readonly read: (key: string) => Promise<StoredFile | null>;
}

/** A cached reading; null when none is kept. */
export const cachedReading = (cache: ReadingCache, key: string) =>
  storeCall("hub.vendorReports.cacheGet", () => cache.get(key));

/** Keeps a reading for `ttlSeconds`. */
export const keepReading = (cache: ReadingCache, key: string, value: string, ttlSeconds: number) =>
  storeCall("hub.vendorReports.cacheSet", () => cache.set(key, value, ttlSeconds));

/** A report's file; null when it is missing. */
export const reportFile = (files: ReportFiles, key: string) =>
  storeCall("hub.vendorReports.readFile", () => files.read(key));
