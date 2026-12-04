/**
 * PKCE for device enrolment (RFC 7636, S256). The agent keeps the verifier and sends only its
 * challenge to the web app, which asks the API for a one-time code bound to it
 * (`POST /api/devices/enrolments`). The agent then trades the code and the verifier for its
 * token (`POST /api/device-agent/enrolments`), so a code seen by anyone else is useless.
 */

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** A verifier of 43 characters from 32 random bytes. `random` is injectable for tests. */
export function createVerifier(
  random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
) {
  return base64url(random(new Uint8Array(32)));
}

/** The S256 challenge of a verifier: 43 base64url characters. */
export async function challengeOf(verifier: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));

  return base64url(new Uint8Array(digest));
}
