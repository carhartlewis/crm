import type { Configuration } from "electron-builder";

/**
 * Packaging for the device agent on macOS, Windows and Linux, one build per chip, English only
 * and maximum compression. `package.ts` stages the bundle and runs electron-builder with this
 * configuration under Node.
 *
 * electron-builder reads the signing and notarization credentials from the environment itself:
 * CSC_LINK and CSC_KEY_PASSWORD (Developer ID Application .p12 on macOS, a code signing
 * certificate on Windows), and APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER, with which
 * macOS builds are notarized. Without them a build is unsigned, for a test machine only.
 */

export const NAME = "Comp AI Device Agent";

export const APP_ID = "ai.trycomp.device-agent";

/** The one GitHub release that holds the newest build of every platform. */
export const RELEASE_TAG = "device-agent";

/**
 * The GitHub repository whose `device-agent` release is the update feed. The desktop app owns the
 * repository's latest release, so the agent reads one fixed release tag through the generic provider:
 * `release-device-agent.yml` replaces its files on each release.
 */
const UPDATE_REPOSITORY = process.env["COMP_DEVICE_AGENT_UPDATE_REPOSITORY"] ?? "carhartlewis/crm";

export function builderConfig(input: {
  readonly assets: string;
  readonly output: string;
  readonly electronVersion: string;
  readonly signed: boolean;
}): Configuration {
  return {
    appId: APP_ID,
    productName: NAME,
    copyright: "Copyright © Bubba AI, Inc.",
    electronVersion: input.electronVersion,
    npmRebuild: false,
    directories: { output: input.output, buildResources: input.assets },
    files: ["dist/**/*", "package.json"],
    // The tray icons are read from disk at runtime, outside the asar archive.
    extraResources: [{ from: input.assets, to: "assets", filter: ["**/*.png", "**/*.ico"] }],
    // Chromium ships every locale it supports; the window is English only.
    electronLanguages: ["en"],
    compression: "maximum",
    asar: true,
    icon: `${input.assets}/icon.png`,
    electronFuses: {
      runAsNode: false,
      enableCookieEncryption: true,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
      resetAdHocDarwinSignature: !input.signed,
    },
    publish: {
      provider: "generic",
      url: `https://github.com/${UPDATE_REPOSITORY}/releases/download/${RELEASE_TAG}`,
    },
    mac: {
      category: "public.app-category.utilities",
      icon: `${input.assets}/icon.icns`,
      artifactName: "Comp-AI-Device-Agent-${version}-mac-${arch}.${ext}",
      target: [
        { target: "dmg", arch: ["arm64", "x64"] },
        // electron-updater installs from the zip; the dmg is for first installs.
        { target: "zip", arch: ["arm64", "x64"] },
      ],
      hardenedRuntime: true,
      entitlements: `${input.assets}/entitlements.mac.plist`,
      entitlementsInherit: `${input.assets}/entitlements.mac.plist`,
      // A menu bar app: no Dock icon.
      extendInfo: { LSUIElement: true },
      ...(input.signed ? { notarize: Boolean(process.env["APPLE_API_KEY"]) } : { identity: null }),
    },
    win: {
      // Installs per user, so an update never needs an administrator prompt.
      target: [{ target: "nsis", arch: ["x64", "arm64"] }],
      artifactName: "Comp-AI-Device-Agent-${version}-win-${arch}.${ext}",
    },
    nsis: { perMachine: false, oneClick: true, buildUniversalInstaller: false },
    linux: {
      category: "Utility",
      executableName: "comp-ai-device-agent",
      target: [
        { target: "deb", arch: ["x64", "arm64"] },
        { target: "AppImage", arch: ["x64", "arm64"] },
      ],
      artifactName: "Comp-AI-Device-Agent-${version}-linux-${arch}.${ext}",
    },
    deb: { packageName: "comp-ai-device-agent" },
  };
}
