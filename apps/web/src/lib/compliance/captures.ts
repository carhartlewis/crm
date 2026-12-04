import type { CaptureDetail, CaptureVerification } from "@comp/core/api";
import { mutationOptions, queryOptions } from "@tanstack/react-query";
import { request } from "../api-fetch.ts";

/**
 * Browser captures (ADR 0058). A proof's `capture_id` names one; captures don't sync, so the proof
 * row reads its record here. A capture never changes, so its record stays fresh.
 */

const capturePath = (id: string) => `/api/evidence-captures/${encodeURIComponent(id)}`;

export const captureQuery = (id: string) =>
  queryOptions({
    queryKey: ["evidence-captures", id],
    queryFn: () => request<CaptureDetail>(capturePath(id)),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** Re-reads a capture's files and checks every hash and its timestamp against the record. */
export const verifyCaptureMutation = mutationOptions({
  mutationKey: ["evidence-captures", "verify"],
  mutationFn: (captureId: string) =>
    request<CaptureVerification>(`${capturePath(captureId)}/verify`, { method: "POST" }),
});

/** The capture's files and a README with the commands that check them, as one zip. */
export const captureExportUrl = (id: string) => `${capturePath(id)}/export`;

/** One of a capture's files: the original PNG, its manifest or its timestamp answer. */
export const captureFileUrl = (id: string, part: "original" | "manifest" | "timestamp") =>
  `${capturePath(id)}/files/${part}`;
