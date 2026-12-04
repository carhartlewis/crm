import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DeviceEnrolled, type EnrolDevice } from "@comp/core/api";
import { Option, Schema } from "effect";
import { challengeOf, createVerifier } from "../pkce.ts";
import {
  API_ROUTES,
  CONNECT_PATH,
  ENROLMENT_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
} from "../shared/constants.ts";
import { thrownMessage } from "../shared/errors.ts";
import type { DeviceInfo, StoredEnrolment } from "../shared/types.ts";
import type { Fetch } from "./reporter.ts";

/**
 * Enrolment through the system browser (RFC 8252): the agent opens the web app's enrolment page
 * with a PKCE challenge, a state and its loopback port; the signed-in member's page asks the API
 * for a one-time code bound to the challenge and hands it to `http://127.0.0.1:<port>/callback`.
 * The agent then trades the code and its verifier for its token. The callback listens on the
 * loopback address only, checks the state, and closes when the flow ends.
 */

export interface EnrolDeps {
  readonly webUrl: string;
  readonly apiUrl: string;
  readonly agentVersion: string;
  readonly deviceInfo: DeviceInfo;
  /** `shell.openExternal`, after the URL passed `isAllowedExternal`. */
  readonly openExternal: (url: string) => Promise<void>;
  readonly fetch: Fetch;
  readonly timeoutMs?: number;
  /** Cancels the flow: the Cancel button, or a new sign-in that replaces this one. */
  readonly signal?: AbortSignal;
  readonly random?: (bytes: Uint8Array) => Uint8Array;
}

export type EnrolOutcome =
  | { readonly status: "enrolled"; readonly enrolment: StoredEnrolment; readonly token: string }
  | { readonly status: "cancelled" }
  | { readonly status: "failed"; readonly message: string };

const SIGN_IN_INCOMPLETE = "The sign-in could not finish. Try again.";

const HEADERS = {
  Connection: "close",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
  "Content-Type": "text/html; charset=utf-8",
} as const;

function page(response: ServerResponse, status: number, title: string, message: string) {
  response.writeHead(status, HEADERS);
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body style="font-family: system-ui, sans-serif; display: grid; place-items: center; height: 100vh; margin: 0">
<main style="text-align: center; max-width: 32rem; padding: 2rem"><h1 style="font-size: 1.25rem">${title}</h1><p>${message}</p></main>
</body></html>`);
}

/** The URL the browser opens, with exactly the parameters the enrolment page reads. */
export function connectUrl(input: {
  readonly webUrl: string;
  readonly challenge: string;
  readonly state: string;
  readonly port: number;
  readonly name: string;
}) {
  const url = new URL(CONNECT_PATH, input.webUrl);

  url.searchParams.set("challenge", input.challenge);
  url.searchParams.set("state", input.state);
  url.searchParams.set("port", String(input.port));
  url.searchParams.set("name", input.name);

  return url.toString();
}

const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

const decodeEnrolled = Schema.decodeUnknownOption(DeviceEnrolled);

const decodeAddress = Schema.decodeUnknownOption(Schema.Struct({ port: Schema.Int }));

/** Starts the loopback callback; resolves with the code of the first valid callback. */
function listen(state: string, signal: AbortSignal) {
  const code = Promise.withResolvers<string | null>();
  const deliver = code.resolve;

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");

    if (request.method !== "GET" || url.pathname !== "/callback") {
      response.writeHead(404, HEADERS);
      response.end();

      return;
    }

    const received = url.searchParams.get("code");

    if (url.searchParams.get("state") !== state || !received) {
      page(response, 400, "Sign-in not recognised", SIGN_IN_INCOMPLETE);

      return;
    }

    page(response, 200, "Device connected", "You can close this tab and return to the agent.");
    deliver(received);
  });

  signal.addEventListener("abort", () => deliver(null), { once: true });

  const port = new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = Option.getOrNull(decodeAddress(server.address()));

      if (address) resolve(address.port);
      else reject(new Error("The callback has no port."));
    });
  });

  return { port, code: code.promise, close: () => server.close() };
}

export async function enrolDevice(deps: EnrolDeps): Promise<EnrolOutcome> {
  const { deviceInfo } = deps;

  if (deviceInfo.hardwareUuid === null) {
    return { status: "failed", message: "This device's hardware id could not be read." };
  }

  const random = deps.random ?? ((bytes: Uint8Array) => crypto.getRandomValues(bytes));
  const verifier = createVerifier(random);
  const challenge = await challengeOf(verifier);
  // A letter first: the web router reads a search value that looks like a number as one.
  const state = `s${hex(random(new Uint8Array(16)))}`;
  const timeout = AbortSignal.timeout(deps.timeoutMs ?? ENROLMENT_TIMEOUT_MS);
  const signal = deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout;
  const callback = listen(state, signal);

  try {
    const port = await callback.port;

    await deps.openExternal(
      connectUrl({ webUrl: deps.webUrl, challenge, state, port, name: deviceInfo.name }),
    );

    const code = await callback.code;

    if (code === null) {
      return deps.signal?.aborted
        ? { status: "cancelled" }
        : { status: "failed", message: "The sign-in took too long. Try again." };
    }

    // Optional facts a probe could not read are left out: JSON drops undefined.
    const body: typeof EnrolDevice.Type = {
      code,
      code_verifier: verifier,
      device: {
        device_key: deviceInfo.hardwareUuid,
        name: deviceInfo.name,
        hostname: deviceInfo.hostname,
        platform: deviceInfo.platform,
        os_version: deviceInfo.osVersion,
        hardware_model: deviceInfo.hardwareModel,
        serial_number: deviceInfo.serialNumber,
        agent_version: deps.agentVersion,
      },
    };

    const response = await deps.fetch(new URL(API_ROUTES.ENROL, deps.apiUrl).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const enrolled = response.ok
      ? Option.getOrNull(decodeEnrolled(await response.json().catch(() => null)))
      : null;

    if (enrolled === null) return { status: "failed", message: SIGN_IN_INCOMPLETE };

    return {
      status: "enrolled",
      token: enrolled.token,
      enrolment: {
        deviceId: enrolled.device_id,
        workspaceName: enrolled.workspace.name,
        personName: enrolled.person.name,
        expectedChecks: [...enrolled.expected_checks],
      },
    };
  } catch (error) {
    return { status: "failed", message: `${SIGN_IN_INCOMPLETE} (${thrownMessage(error)})` };
  } finally {
    callback.close();
  }
}
