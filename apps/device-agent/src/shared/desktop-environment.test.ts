import { describe, expect, it } from "bun:test";
import { DESKTOP_LABELS, describeSession, detectActiveDesktop } from "./desktop-environment.ts";

describe("detectActiveDesktop", () => {
  it("reads the freedesktop list in its own order", () => {
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "ubuntu:GNOME" })).toBe("gnome");
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "GNOME:KDE" })).toBe("gnome");
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "X-Cinnamon" })).toBe("cinnamon");
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "KDE" })).toBe("kde");
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "XFCE" })).toBe("xfce");
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "MATE" })).toBe("mate");
  });

  it("does not let the GNOME pattern claim Ubuntu MATE", () => {
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "ubuntu-mate" })).toBe("mate");
  });

  it("treats the GNOME-family desktops as GNOME", () => {
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "Pantheon" })).toBe("gnome");
    expect(detectActiveDesktop({ XDG_CURRENT_DESKTOP: "Budgie:GNOME" })).toBe("gnome");
  });

  it("falls through to the session variables only when the first set one is absent", () => {
    expect(
      detectActiveDesktop({
        XDG_SESSION_DESKTOP: "plasma",
        DESKTOP_SESSION: "gnome",
      }),
    ).toBe("kde");
  });

  it("does not fill a known-but-unmatched value from a stale variable", () => {
    expect(
      detectActiveDesktop({
        XDG_CURRENT_DESKTOP: "sway",
        XDG_SESSION_DESKTOP: "gnome",
      }),
    ).toBeNull();
  });

  it("answers null when nothing names a desktop", () => {
    expect(detectActiveDesktop({})).toBeNull();
  });

  it("keeps a person-facing label for every desktop", () => {
    expect(DESKTOP_LABELS).toEqual({
      gnome: "GNOME",
      kde: "KDE Plasma",
      cinnamon: "Cinnamon",
      xfce: "XFCE",
      mate: "MATE",
    });
  });
});

describe("describeSession", () => {
  it("names the first set session variable, bounded", () => {
    expect(describeSession({ XDG_CURRENT_DESKTOP: "KDE" })).toBe("XDG_CURRENT_DESKTOP=KDE");
    expect(describeSession({})).toBeNull();
    expect(describeSession({ DESKTOP_SESSION: "x".repeat(400) })?.length).toBeLessThan(230);
  });
});
