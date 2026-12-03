import {
  DESKTOP_UPDATE_TRACKS,
  type DesktopUpdateState,
  type DesktopUpdateTrack,
} from "@comp/core/desktop";
import { Option, Schema } from "effect";

/** As T3 Code: the first check waits for launch to settle, then one every four hours. */
export const UPDATE_STARTUP_DELAY_MS = 15_000;
export const UPDATE_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000;

export type UpdateEvent =
  | { readonly type: "checking" }
  | { readonly type: "available"; readonly version: string }
  | { readonly type: "not-available" }
  | { readonly type: "progress"; readonly percent: number }
  | { readonly type: "downloaded"; readonly version: string }
  | { readonly type: "error"; readonly message: string };

/** The channel a build was released on, from its version (ADR 0051). */
export function buildChannel(version: string): "stable" | "nightly" | "preview" {
  if (/-nightly\./.test(version)) return "nightly";

  if (/-preview\./.test(version)) return "preview";

  return "stable";
}

const decodeSavedTrack = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ track: Schema.Literals(DESKTOP_UPDATE_TRACKS) })),
);

/** The track saved in update-track.json, or undefined for a missing or unreadable file. */
export function parseSavedTrack(text: string | undefined): DesktopUpdateTrack | undefined {
  return text === undefined
    ? undefined
    : Option.getOrUndefined(Option.map(decodeSavedTrack(text), (saved) => saved.track));
}

export function serializeTrack(track: DesktopUpdateTrack) {
  return JSON.stringify({ track });
}

/** A build follows its own channel until the person picks a track. */
export function defaultTrack(version: string): DesktopUpdateTrack {
  return buildChannel(version) === "nightly" ? "nightly" : "stable";
}

/**
 * electron-updater's settings for a track. Nightly reads GitHub prereleases on the `nightly`
 * channel (nightly-mac.yml, nightly.yml); Stable reads the latest release. A nightly build on the
 * Stable track may move to an older version: the latest stable is behind the nightly it runs.
 */
export function trackSettings(track: DesktopUpdateTrack, currentVersion: string) {
  return {
    channel: track === "nightly" ? "nightly" : "latest",
    allowPrerelease: track === "nightly",
    allowDowngrade: track === "stable" && buildChannel(currentVersion) === "nightly",
  };
}

export function initialUpdateState(
  currentVersion: string,
  disabled: string | null,
  track: DesktopUpdateTrack = defaultTrack(currentVersion),
): DesktopUpdateState {
  return {
    status: disabled === null ? "idle" : "disabled",
    track,
    currentVersion,
    version: null,
    percent: null,
    checkedAt: null,
    message: disabled,
  };
}

/**
 * The next state after an updater event. A downloaded update outlives later checks and their
 * failures: it still installs on quit, so the person keeps their Restart button.
 */
export function reduceUpdate(
  state: DesktopUpdateState,
  event: UpdateEvent,
  now: number,
): DesktopUpdateState {
  if (state.status === "disabled") return state;
  const downloaded = state.status === "downloaded";

  switch (event.type) {
    case "checking":
      return downloaded ? state : { ...state, status: "checking", message: null };
    case "available":
      if (downloaded && state.version === event.version) return { ...state, checkedAt: now };

      return {
        ...state,
        status: "downloading",
        version: event.version,
        percent: 0,
        checkedAt: now,
        message: null,
      };
    case "not-available":
      return downloaded
        ? { ...state, checkedAt: now }
        : {
            ...state,
            status: "up-to-date",
            version: null,
            percent: null,
            checkedAt: now,
            message: null,
          };
    case "progress":
      return {
        ...state,
        status: "downloading",
        percent: Math.max(0, Math.min(100, Math.round(event.percent))),
      };
    case "downloaded":
      return {
        ...state,
        status: "downloaded",
        version: event.version,
        percent: 100,
        message: null,
      };
    case "error":
      return downloaded
        ? state
        : {
            ...state,
            status: "error",
            percent: null,
            checkedAt: now,
            message: updateErrorMessage(event.message),
          };
  }
}

/** Updater errors carry HTTP bodies and stack traces; the person gets one sentence. */
export function updateErrorMessage(raw: string) {
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|net::ERR_/i.test(raw))
    return "Couldn't reach the update server. Check your connection and try again.";

  if (/code signature|signature|codesign/i.test(raw))
    return "The update didn't pass macOS's signature check, so it wasn't installed.";

  if (/read-only volume|translocat/i.test(raw))
    return "Move Comp AI to your Applications folder to get updates.";

  return "The update check failed. Try again later.";
}

/** Why this copy of the app can't update itself, or null when it can. */
export function updatesDisabledReason(input: {
  readonly packaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly inApplicationsFolder: boolean;
  readonly version: string;
}): string | null {
  if (!input.packaged) return "Updates are off in development builds.";

  if (buildChannel(input.version) === "preview") return "Preview builds don't update.";

  if (input.platform !== "darwin" && input.platform !== "win32")
    return "Updates aren't available on this platform yet.";

  // Squirrel can't replace an app running from a disk image or the Downloads folder.
  if (input.platform === "darwin" && !input.inApplicationsFolder)
    return "Move Comp AI to your Applications folder to get updates.";

  return null;
}

/** The part of electron-updater's `AppUpdater` this uses; a fake in tests. */
export interface Updater {
  channel: string | null;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  checkForUpdates(): Promise<object | null>;
  quitAndInstall(): void;
  on(event: "checking-for-update", listener: () => void): void;
  on(event: "update-available", listener: (info: { version: string }) => void): void;
  on(event: "update-not-available", listener: () => void): void;
  on(event: "download-progress", listener: (progress: { percent: number }) => void): void;
  on(event: "update-downloaded", listener: (info: { version: string }) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
}

export interface UpdatesOptions {
  /**
   * electron-updater's `autoUpdater` in the app, imported only when updates are on and after
   * launch: it pulls in a YAML parser, semver and fs helpers the first window doesn't need.
   */
  readonly load: () => Promise<Updater>;
  readonly currentVersion: string;
  readonly disabled: string | null;
  /** The track the person picked, if they did; their build's channel otherwise. */
  readonly track: DesktopUpdateTrack | undefined;
  /** Saves a newly picked track for later launches. */
  readonly saveTrack: (track: DesktopUpdateTrack) => void;
  readonly now: () => number;
  readonly setTimeout: (run: () => void, ms: number) => void;
  readonly setInterval: (run: () => void, ms: number) => void;
  /** Called with every new state, for the window. */
  readonly publish: (state: DesktopUpdateState) => void;
}

/**
 * Checks for desktop updates in the background and downloads them. A downloaded update installs
 * when the app quits; `install` restarts into it now.
 */
export function createUpdates(options: UpdatesOptions) {
  const { now } = options;
  let state = initialUpdateState(options.currentVersion, options.disabled, options.track);
  let pending: Promise<DesktopUpdateState> | undefined;
  let updater: Updater | undefined;
  let loading: Promise<Updater | undefined> | undefined;

  function apply(event: UpdateEvent) {
    const next = reduceUpdate(state, event, now());

    if (next === state) return;

    state = next;
    options.publish(state);
  }

  function load() {
    loading ??= options.load().then(
      (loaded) => {
        loaded.on("checking-for-update", () => apply({ type: "checking" }));
        loaded.on("update-available", (info) =>
          apply({ type: "available", version: info.version }),
        );
        loaded.on("update-not-available", () => apply({ type: "not-available" }));
        loaded.on("download-progress", (progress) =>
          apply({ type: "progress", percent: progress.percent }),
        );
        loaded.on("update-downloaded", (info) =>
          apply({ type: "downloaded", version: info.version }),
        );
        loaded.on("error", (error) => apply({ type: "error", message: String(error?.message) }));
        updater = loaded;

        return loaded;
      },
      (error) => {
        apply({ type: "error", message: String(error) });

        return undefined;
      },
    );

    return loading;
  }

  /** One check at a time; a click while one runs joins it. A download in progress isn't restarted. */
  function check(): Promise<DesktopUpdateState> {
    if (state.status === "disabled" || state.status === "downloading")
      return Promise.resolve(state);

    pending ??= load()
      .then((loaded) => {
        if (!loaded) return null;
        const settings = trackSettings(state.track, options.currentVersion);
        loaded.channel = settings.channel;
        loaded.allowPrerelease = settings.allowPrerelease;
        // After the channel: electron-updater turns downgrades on whenever the channel is set.
        loaded.allowDowngrade = settings.allowDowngrade;

        return loaded.checkForUpdates();
      })
      .catch((error) => {
        // electron-updater emits "error" too; this covers a rejection without one.
        apply({ type: "error", message: error instanceof Error ? error.message : String(error) });
      })
      .then(() => state)
      .finally(() => {
        pending = undefined;
      });

    return pending;
  }

  return {
    state: () => state,
    check,
    /** Starts the startup check, which loads the updater, and the poll. */
    start() {
      if (state.status === "disabled") return;

      options.setTimeout(() => void check(), UPDATE_STARTUP_DELAY_MS);
      options.setInterval(() => void check(), UPDATE_POLL_INTERVAL_MS);
    },
    install() {
      if (state.status === "downloaded") updater?.quitAndInstall();
    },
    /**
     * Switches between Stable and Nightly, saves the choice and checks the new track at once. An
     * update already downloaded stays ready; one found on the old track is forgotten.
     */
    setTrack(track: DesktopUpdateTrack): Promise<DesktopUpdateState> {
      if (track === state.track) return Promise.resolve(state);

      options.saveTrack(track);
      const downloaded = state.status === "downloaded";

      state = downloaded
        ? { ...state, track }
        : {
            ...state,
            track,
            status: state.status === "disabled" ? "disabled" : "idle",
            version: null,
            percent: null,
            message: state.status === "disabled" ? state.message : null,
          };
      options.publish(state);

      return check();
    },
    /** Settles once the updater is loaded and listening (tests wait on it). */
    ready: async () => {
      if (state.status !== "disabled") await load();
    },
  };
}
