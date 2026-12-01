/**
 * User-agent client hints for a chat browser's requests (ADR 0050). Chromium sends `Sec-CH-UA`
 * headers only through an embedder delegate Electron doesn't provide, so a webview's requests go
 * out with Chrome's user agent and no hints while its `navigator.userAgentData` reports them: the
 * mismatch bot checks look for. Main adds them here, with the values the page itself reports.
 */

/** What the hints describe: Chromium's version and the machine it runs on. */
export interface BrowserIdentity {
  /** Full Chromium version, such as `156.0.8078.109`. */
  readonly chromeVersion: string;
  /** As `navigator.userAgentData.platform`: `macOS`, `Windows` or `Linux`. */
  readonly platform: string;
  readonly platformVersion: string;
  /** As Chromium reports it: `arm` or `x86`. */
  readonly architecture: string;
}

const GREASE_CHARS = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"];
const GREASE_VERSIONS = ["8", "99", "24"];

/**
 * The brand list as Chromium builds it without a vendor brand (`GenerateBrandVersionList`): a
 * GREASE brand and Chromium, ordered and spelt from the major version.
 */
export function brands(chromeVersion: string, full = false) {
  const seed = Number.parseInt(chromeVersion, 10);

  const grease = {
    brand: `Not${GREASE_CHARS[seed % GREASE_CHARS.length]}A${GREASE_CHARS[(seed + 1) % GREASE_CHARS.length]}Brand`,
    version: GREASE_VERSIONS[seed % GREASE_VERSIONS.length] ?? "8",
  };

  const list = [grease, { brand: "Chromium", version: String(seed) }];

  if (full) {
    grease.version += ".0.0.0";
    list[1] = { brand: "Chromium", version: chromeVersion };
  }

  return seed % 2 === 0 ? list : list.toReversed();
}

const header = (list: { brand: string; version: string }[]) =>
  list.map(({ brand, version }) => `"${brand}";v="${version}"`).join(", ");

const quoted = (value: string) => `"${value}"`;

/** The hints every secure request carries, and the ones a site has to ask for (`Accept-CH`). */
export function clientHints(identity: BrowserIdentity) {
  return {
    always: {
      "sec-ch-ua": header(brands(identity.chromeVersion)),
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": quoted(identity.platform),
    },
    requested: {
      "sec-ch-ua-full-version-list": header(brands(identity.chromeVersion, true)),
      "sec-ch-ua-full-version": quoted(identity.chromeVersion),
      "sec-ch-ua-platform-version": quoted(identity.platformVersion),
      "sec-ch-ua-arch": quoted(identity.architecture),
      "sec-ch-ua-bitness": quoted("64"),
      "sec-ch-ua-model": quoted(""),
      "sec-ch-ua-wow64": "?0",
      "sec-ch-ua-form-factors": quoted("Desktop"),
    },
  };
}

/** Origins whose `Accept-CH` main remembers, as Chrome keeps them for the session. */
const ORIGIN_LIMIT = 500;

const headerValue = (headers: Record<string, string | string[]>, name: string) =>
  Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === name)
    .flatMap(([, value]) => value)
    .join(",");

/**
 * A partition's client hints: what a site asked for in `Accept-CH` on a page load, and the
 * headers each request gets. Hints go only to secure origins, as in Chrome.
 */
export function createClientHints(identity: BrowserIdentity) {
  const hints = clientHints(identity);
  const asked = new Map<string, Set<string>>();

  return {
    /** A page's response: remember the hints its origin asks for. */
    received(url: string, resourceType: string, headers: Record<string, string | string[]>) {
      if (resourceType !== "mainFrame" || !URL.canParse(url)) return;

      const accept = headerValue(headers, "accept-ch");

      if (!accept) return;

      const { origin } = new URL(url);

      const wanted = accept
        .split(",")
        .map((each) => each.trim().toLowerCase())
        .filter((each) => each in hints.requested);

      asked.delete(origin);
      asked.set(origin, new Set(wanted));

      if (asked.size > ORIGIN_LIMIT) asked.delete(asked.keys().next().value ?? "");
    },
    /** The request's headers with the hints it should carry. */
    headers(url: string, headers: Record<string, string>) {
      if (!URL.canParse(url)) return headers;

      const { protocol, origin } = new URL(url);

      if (protocol !== "https:" && protocol !== "wss:") return headers;

      const wanted = asked.get(origin.replace(/^wss:/, "https:"));
      const extra = Object.entries(hints.requested).filter(([name]) => wanted?.has(name));

      return { ...headers, ...hints.always, ...Object.fromEntries(extra) };
    },
  };
}
