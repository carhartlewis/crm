/** Same-origin calls to the JSON API, throwing its error `message` on failure. */

/** The body of an API error (the `@comp/core/api` error schemas all carry a `message`). */
interface ApiFailure {
  readonly message?: string;
}

/**
 * A refused API call: its message for people, and its HTTP status for code that must tell a
 * missing thing (404) from a failure, as a route loader does to show Not found.
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** Whether a call failed because what it asked for isn't there, or isn't the caller's to see. */
export function isNotFound(error: Error | null) {
  return error instanceof ApiError && error.status === 404;
}

export async function send(path: string, init: RequestInit = {}) {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: init.body ? { "content-type": "application/json" } : undefined,
  });

  if (!response.ok) {
    const failure: ApiFailure = await response.json().catch(() => ({}));

    throw new ApiError(failure.message ?? "Something went wrong. Try again.", response.status);
  }

  return response;
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await send(path, init);

  // SAFETY: the endpoint's success schema in `@comp/core/api` is `T`; each caller names it.
  return (await response.json()) as T;
}
