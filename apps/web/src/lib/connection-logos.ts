import { queryOptions } from "@tanstack/react-query";
import { request } from "./api-fetch.ts";

/** Logos are per user and workspace in the key, so one account's cache never serves another. */
export const connectionKeys = {
  all: ["connections"] as const,
  list: (userId: string, workspaceId: string) =>
    [...connectionKeys.all, userId, workspaceId] as const,
};

/** Each app's logo URL in our storage, by app id. Logos change rarely: fresh for an hour. */
export const connectionLogosQuery = (userId: string, workspaceId: string) =>
  queryOptions({
    queryKey: [...connectionKeys.list(userId, workspaceId), "logos"] as const,
    queryFn: () => request<Readonly<Record<string, string | null>>>("/api/connections/logos"),
    staleTime: 60 * 60 * 1000,
  });
