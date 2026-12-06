import { createHash } from "node:crypto";
import type { ScanBase } from "@comp/integrations";
import { PROWLER_VERSION, PYTHON_PATH_FILE, SCAN_PATHS, SCAN_RUNTIME } from "./prowler.ts";
import { FINDINGS_CONVERTER_SCRIPT } from "./prowler-converter.ts";
import { SCAN_RUNNER_SCRIPT, SCANNER_LAUNCHER_SCRIPT } from "./prowler-scripts.ts";

/**
 * How a scan base is built (spec 9.1.5): the pinned Prowler in a root-owned venv with its
 * scripts, and for the `powershell` base PowerShell and its modules. The base's name hashes every
 * step, so a change builds a new base.
 */

/** One setup step of a base snapshot. */
export interface SetupStep {
  readonly name: string;
  readonly script: string;
  readonly sudo: boolean;
}

const writeScript = (path: string, content: string, mode = "0644") =>
  `printf '%s' '${Buffer.from(content).toString("base64")}' | base64 -d > ${path} && chmod ${mode} ${path}`;

/** Runs the launcher in isolated, unbuffered Python, so each line reaches the runner at once. */
const SCANNER_SCRIPT = `#!/bin/bash
exec ${SCAN_PATHS.python} -I -u ${SCAN_PATHS.launcher} "$@"
`;

/** PowerShell for the Azure and Microsoft 365 scans. Each download is checked against its SHA-256. */
export const POWERSHELL_VERSION = "7.5.11";

const POWERSHELL_SHA256 = "82a8b13d92b0f3ae48e56cf2f3f7961679371736ca90145ca71617c2913ba9d8";

export const POWERSHELL_HOME = "/opt/microsoft/powershell/7";

/** The modules the Exchange Online and Teams checks call, pinned with their SHA-256. */
export const POWERSHELL_MODULES = [
  {
    name: "ExchangeOnlineManagement",
    version: "3.9.2",
    sha256: "3c9d862971e7e620fb3b3b76dcc5bf8949e8e40cf860fa1c3099fbc78669ef93",
  },
  {
    name: "MicrosoftTeams",
    version: "7.9.0",
    sha256: "731b487777b2a2ba7fb3cfb4112799d3408dc695e8814921251cd3572e948a3e",
  },
  {
    name: "MSAL.PS",
    version: "4.37.0.0",
    sha256: "3bce5245a6ca83be3a01696c6781d254bc217b6514ef6ddb7f309b08fa2fb2db",
  },
] as const;

const PYTHON_STEPS: readonly SetupStep[] = [
  {
    name: "locate python",
    script: `py=$(command -v python3.13 || command -v python3) && "$py" -c 'import sys; sys.exit(0 if (3, 10) <= sys.version_info[:2] <= (3, 13) else 1)' && printf '%s' "$py" > ${PYTHON_PATH_FILE}`,
    sudo: false,
  },
  {
    name: "install",
    script: `py=$(cat ${PYTHON_PATH_FILE}) && install -d -m 0755 -o root -g root ${SCAN_PATHS.install} && "$py" -m venv --without-pip ${SCAN_PATHS.install}/venv && "$py" -m pip --python ${SCAN_PATHS.install}/venv/bin/python install --no-cache-dir --disable-pip-version-check --root-user-action=ignore --quiet prowler==${PROWLER_VERSION}`,
    sudo: true,
  },
  {
    name: "scripts",
    script: [
      writeScript(SCAN_PATHS.runner, SCAN_RUNNER_SCRIPT),
      writeScript(SCAN_PATHS.launcher, SCANNER_LAUNCHER_SCRIPT),
      writeScript(SCAN_PATHS.converter, FINDINGS_CONVERTER_SCRIPT),
      writeScript(SCAN_PATHS.scanner, SCANNER_SCRIPT, "0755"),
    ].join(" && "),
    sudo: true,
  },
  {
    name: "verify",
    script: `${SCAN_PATHS.prowler} --version | grep -qF 'Prowler ${PROWLER_VERSION}'`,
    sudo: false,
  },
];

const POWERSHELL_STEPS: readonly SetupStep[] = [
  {
    // The tarball runs on x86_64 only, like the sandbox.
    name: "install powershell",
    script: [
      `[ "$(uname -m)" = x86_64 ]`,
      `tmp=$(mktemp -d)`,
      `curl -fsSL --retry 3 -o "$tmp/pwsh.tar.gz" https://github.com/PowerShell/PowerShell/releases/download/v${POWERSHELL_VERSION}/powershell-${POWERSHELL_VERSION}-linux-x64.tar.gz`,
      `echo "${POWERSHELL_SHA256}  $tmp/pwsh.tar.gz" | sha256sum -c --quiet -`,
      `install -d -m 0755 ${POWERSHELL_HOME}`,
      `tar -xzf "$tmp/pwsh.tar.gz" -C ${POWERSHELL_HOME}`,
      `chmod 0755 ${POWERSHELL_HOME}/pwsh`,
      `ln -sf ${POWERSHELL_HOME}/pwsh /usr/bin/pwsh`,
      `rm -rf "$tmp"`,
    ].join(" && "),
    sudo: true,
  },
  {
    // Each module is unpacked where every user's PowerShell finds it.
    name: "install powershell modules",
    script: [
      `py=$(cat ${PYTHON_PATH_FILE})`,
      `tmp=$(mktemp -d)`,
      ...POWERSHELL_MODULES.map((module) => {
        const folder = `${POWERSHELL_HOME}/Modules/${module.name}/${module.version}`;

        return [
          `curl -fsSL --retry 3 -o "$tmp/${module.name}.nupkg" https://www.powershellgallery.com/api/v2/package/${module.name}/${module.version}`,
          `echo "${module.sha256}  $tmp/${module.name}.nupkg" | sha256sum -c --quiet -`,
          `install -d -m 0755 ${folder}`,
          `"$py" -m zipfile -e "$tmp/${module.name}.nupkg" ${folder}`,
          `rm -rf ${folder}/_rels ${folder}/package '${folder}/[Content_Types].xml' ${folder}/*.nuspec`,
        ].join(" && ");
      }),
      `chmod -R a+rX ${POWERSHELL_HOME}/Modules`,
      `rm -rf "$tmp"`,
    ].join(" && "),
    sudo: true,
  },
  {
    name: "verify powershell",
    script: `POWERSHELL_TELEMETRY_OPTOUT=1 pwsh -NoLogo -NoProfile -NonInteractive -Command 'if ((Get-Module -ListAvailable ${POWERSHELL_MODULES.map((module) => module.name).join(",")} | Select-Object -ExpandProperty Name -Unique).Count -ne ${POWERSHELL_MODULES.length}) { exit 1 }'`,
    sudo: false,
  },
];

/**
 * Builds each base: finds a supported Python, installs the pinned Prowler into a root-owned venv,
 * writes the scripts, and checks the installed version. The `powershell` base also installs the
 * pinned PowerShell and its modules. Only this build reaches the package hosts, and it has no
 * credential.
 */
export const SCAN_SETUP = {
  python: PYTHON_STEPS,
  powershell: [...PYTHON_STEPS, ...POWERSHELL_STEPS],
} as const satisfies Record<ScanBase, readonly SetupStep[]>;

/** Package hosts only: each base is built before any credential exists. */
export const SETUP_HOSTS = {
  python: ["pypi.org", "files.pythonhosted.org"],
  powershell: [
    "pypi.org",
    "files.pythonhosted.org",
    "github.com",
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
    "www.powershellgallery.com",
    "cdn.powershellgallery.com",
  ],
} as const satisfies Record<ScanBase, readonly string[]>;

const REBUILD_LABEL = /^[a-z0-9][a-z0-9.-]{0,31}$/;

/**
 * A base snapshot's name: a hash of the base, the Prowler version, the runtime, the sandbox region
 * and the setup steps (which hold every script), so any change builds a new base. A rebuild label
 * forces a new base without a code change.
 */
export function scanBaseName(options: {
  readonly sandboxRegion: string;
  readonly base?: ScanBase | undefined;
  readonly rebuild?: string | undefined;
}): string {
  if (options.rebuild !== undefined && !REBUILD_LABEL.test(options.rebuild))
    throw new Error("invalid scan base rebuild label");

  const base = options.base ?? "python";

  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        base,
        version: PROWLER_VERSION,
        runtime: SCAN_RUNTIME,
        region: options.sandboxRegion,
        steps: SCAN_SETUP[base],
        rebuild: options.rebuild,
      }),
    )
    .digest("hex");

  return `comp-scan-${hash.slice(0, 20)}`;
}
