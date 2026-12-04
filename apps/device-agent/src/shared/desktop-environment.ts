/**
 * The Linux desktop environment of the running session.
 *
 * Ported from comp-v2's `checks/linux/desktop-environment.ts`. Every reader the agent has answers
 * for the schema or the config file it is pointed at, not for the session the person is in: on a
 * KDE session `gsettings get org.gnome.desktop.session idle-delay` still succeeds and returns
 * GNOME's compiled default. The branch is therefore picked from the session's own environment,
 * and an unknown desktop is reported as unknown, never read as GNOME.
 */

/** The session's environment, as plain strings: the main process passes `process.env`. */
export type DesktopEnvironment = Readonly<Record<string, string | undefined>>;

/** The desktop environments the agent knows how to read settings from. */
export type LinuxDesktop = "gnome" | "kde" | "cinnamon" | "xfce" | "mate";

/** How each desktop is named to a person and in evidence. */
export const DESKTOP_LABELS: Record<LinuxDesktop, string> = {
  gnome: "GNOME",
  kde: "KDE Plasma",
  cinnamon: "Cinnamon",
  xfce: "XFCE",
  mate: "MATE",
};

/**
 * How each desktop spells itself in the session environment.
 *
 * `XDG_CURRENT_DESKTOP` is a colon-separated list ("ubuntu:GNOME", "X-Cinnamon"), and the other
 * session variables use their own names ("plasma", "plasmawayland"). GNOME is matched last so a
 * compound value resolves to the desktop that owns the session: Ubuntu MATE spells itself
 * "ubuntu-mate", which the GNOME pattern would otherwise claim.
 *
 * Pantheon (elementary) and Budgie sit under the GNOME pattern because they read the screen lock
 * from the same keys. Desktops whose lock lives somewhere else (LXQt, Deepin, COSMIC, i3, sway)
 * stay unmatched on purpose: guessing GNOME's schema on one reports a lock the session does not
 * apply.
 */
const DESKTOP_PATTERNS: ReadonlyArray<readonly [LinuxDesktop, RegExp]> = [
  ["cinnamon", /cinnamon/],
  ["kde", /kde|plasma/],
  ["xfce", /xfce/],
  ["mate", /mate/],
  ["gnome", /gnome|unity|ubuntu|pantheon|elementary|budgie/],
];

/** In priority order: the freedesktop standard first, then the two session variables. */
const DESKTOP_VARIABLES = [
  "XDG_CURRENT_DESKTOP",
  "XDG_SESSION_DESKTOP",
  "DESKTOP_SESSION",
] as const;

/**
 * The desktop environment running this session, or null when nothing in the environment says.
 *
 * The variables are tried in priority order, but only until the first one that is set: once a
 * set variable names a desktop this map has no pattern for, that is the freedesktop standard
 * telling us the real answer, not a gap to fill from a stale leftover in another variable.
 */
export function detectActiveDesktop(env: DesktopEnvironment): LinuxDesktop | null {
  for (const variable of DESKTOP_VARIABLES) {
    const value = env[variable]?.toLowerCase();

    if (!value) continue;

    // The list is in the session's own preference order, so its entries are resolved in that
    // order and the pattern list only breaks ties inside one entry.
    for (const entry of value.split(":")) {
      const match = DESKTOP_PATTERNS.find(([, pattern]) => pattern.test(entry));

      if (match) return match[0];
    }

    return null;
  }

  return null;
}

/** Whether a desktop is one the agent can read a setting from. */
export function isKnownDesktop(desktop: LinuxDesktop | null): boolean {
  return desktop !== null;
}

/** Enough of the session name to identify a desktop, and short enough for check evidence. */
const MAX_SESSION_LENGTH = 200;

/**
 * What the session calls itself, for evidence: `XDG_CURRENT_DESKTOP=KDE`, or null.
 *
 * A desktop with no reader is reported as undetermined, and every one of them reads the same on
 * the dashboard unless the evidence says which it was.
 */
export function describeSession(env: DesktopEnvironment): string | null {
  for (const variable of DESKTOP_VARIABLES) {
    const value = env[variable];

    if (value) return `${variable}=${value.slice(0, MAX_SESSION_LENGTH)}`;
  }

  return null;
}
