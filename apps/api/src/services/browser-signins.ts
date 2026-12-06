import {
  type BrowserSigninCode,
  type BrowserSigninSaved,
  Invalid,
  type SaveBrowserSignin,
  type StartBrowserSignin,
  Unauthorized,
} from "@comp/core/api";
import {
  BROWSER_SIGNIN_STATUSES,
  browserSigninAccountProblem,
  browserSigninLabelProblem,
  type BrowserCookie,
  BrowserCookies,
  hostInSites,
  registrableDomain,
} from "@comp/core/evidence-capture";
import { DEDUPE_KEYS } from "@comp/core/events";
import { ID_PREFIXES, isRecordId } from "@comp/core/ids";
import type { Kv } from "@comp/core/kv";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../config.ts";
import { CaptureRuns as CaptureRunsService } from "./browser-evidence/capture-runs.ts";
import type { CaptureRuns, OpenedSignin, SigninVault } from "./browser-evidence/contracts.ts";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceRead,
  complianceWrite,
  invalid,
  notFound,
  requireId,
  requireManager,
  txidOf,
} from "./compliance/context.ts";
import { type CredentialSealer, createCredentialSealer } from "./credentials.ts";
import { hashSecret } from "./devices/tokens.ts";
import { Kv as KvService } from "./Kv.ts";
import type { Actor } from "./record-writes.ts";
import { type DbTx, transactWithTxid } from "./txid.ts";

/**
 * Browser sign-ins (ADR 0058, spec 5). An owner or admin saves the session cookies of one account
 * on one site so scheduled captures can run without the desktop app. The window asks for a
 * single-use code with its session; the desktop app's main process reads the chat partition's
 * cookies and sends them with that code, so cookies never pass through the window, the agent, a
 * shape, a log or a step token. They are sealed with AES-256-GCM (the connection sealer, purpose
 * `browser-signin`) and bound to `browser-signin:<workspaceId>:<signinId>`; only the browser
 * runner opens them, through `SigninVault`.
 */

/** How long a save code works. */
export const BROWSER_SIGNIN_CODE_TTL_SECONDS = 600;

export const BROWSER_SIGNIN_CODE_PREFIX = "bsc1";

const SEALER_PURPOSE = "browser-signin";

/** What a sealed sign-in is bound to. */
export const signinAssociatedData = (workspaceId: string, signinId: string) =>
  `browser-signin:${workspaceId}:${signinId}`;

/** What a save code stands for: one member, one workspace, one site, maybe one sign-in to renew. */
const PendingSave = Schema.Struct({
  workspaceId: Schema.String,
  userId: Schema.String,
  site: Schema.String,
  signinId: Schema.NullOr(Schema.String),
  label: Schema.String,
  account: Schema.NullOr(Schema.String),
  signinUrl: Schema.String,
});

type PendingSave = typeof PendingSave.Type;

const decodePending = Schema.decodeUnknownOption(Schema.fromJsonString(PendingSave));
const decodeCookies = Schema.decodeUnknownOption(Schema.fromJsonString(BrowserCookies));

const codeKey = (code: string) => `browser-signin:code:${hashSecret(code)}`;

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

export interface BrowserSigninsService extends SigninVault {
  /** A single-use code for one save, for owners and admins. */
  readonly startSave: (
    actor: Actor,
    input: typeof StartBrowserSignin.Type,
  ) => Effect.Effect<typeof BrowserSigninCode.Type, ComplianceError>;
  /** Takes a code once and saves the cookies it may keep. */
  readonly save: (
    input: typeof SaveBrowserSignin.Type,
  ) => Effect.Effect<typeof BrowserSigninSaved.Type, Unauthorized | Invalid>;
  /** Removes a sign-in, for owners and admins. */
  readonly remove: (actor: Actor, id: string) => Effect.Effect<{ txid: number }, ComplianceError>;
  /**
   * A member's own sign-in for a site, made when they schedule a capture of a page they opened in
   * their chat's browser: it runs in their desktop app, where that session lives, so nothing is
   * saved first. Membership is the caller's to check.
   */
  readonly forSchedule: (input: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly site: string;
    readonly signinUrl: string;
  }) => Promise<string>;
  /** Where its captures run (ADR 0058), for owners and admins. */
  readonly setRunner: (
    actor: Actor,
    id: string,
    runner: "sandbox" | "desktop",
  ) => Effect.Effect<{ txid: number }, ComplianceError>;
}

export interface BrowserSigninsDeps extends ComplianceDeps {
  readonly kv: Pick<Kv, "set" | "take">;
  readonly sealer: CredentialSealer;
  /** Wakes the workflow steps that wait for a sign-in once it works again. */
  readonly captureRuns: CaptureRuns;
  readonly random?: (bytes: Uint8Array) => Uint8Array;
  readonly log?: (message: string, cause?: unknown) => void;
}

/** A sign-in's label, trimmed and checked by the rule the form shares. */
function labelOf(value: string) {
  const problem = browserSigninLabelProblem(value);

  if (problem) throw invalid(problem);

  return value.trim();
}

/** A sign-in's account, trimmed, or null when empty. */
function accountOf(value: string | null | undefined) {
  const problem = browserSigninAccountProblem(value ?? "");

  if (problem) throw invalid(problem);

  return value?.trim() || null;
}

/** An `https` sign-in page and the site its cookies are kept for. */
function siteOf(address: string) {
  let url: URL;

  try {
    url = new URL(address.trim());
  } catch {
    throw invalid("Use the address of the site's sign-in page.");
  }

  if (url.protocol !== "https:") throw invalid("Use an https address.");

  const site = registrableDomain(url.hostname);

  if (!site) throw invalid("Use the address of a public site.");

  return { url: url.href, site };
}

/** The cookies a sign-in keeps: only those of its sites and their subdomains. */
export function cookiesFor(cookies: readonly BrowserCookie[], sites: readonly string[]) {
  return cookies.filter((cookie) => hostInSites(cookie.domain, sites));
}

const decodeSites = Schema.decodeUnknownOption(Schema.Array(Schema.String));
const decodeStatus = Schema.decodeUnknownOption(Schema.Literals(BROWSER_SIGNIN_STATUSES));

type SigninRow = NonNullable<Awaited<ReturnType<typeof signinRow>>>;

const signinRow = (tx: DbTx, workspaceId: string, id: string) =>
  tx.orm.public.BrowserSignin.where({ workspaceId, id }).first();

/** A row's sites; none when the stored JSON is not a list of sites. */
const sitesOf = (row: Pick<SigninRow, "sites">): readonly string[] =>
  Option.getOrElse(decodeSites(row.sites), (): readonly string[] => []);

/** A row's status; an unknown one counts as paused, so nothing runs with it. */
const statusOf = (row: Pick<SigninRow, "status">): OpenedSignin["status"] =>
  Option.getOrElse(decodeStatus(row.status), (): OpenedSignin["status"] => "paused");

export function makeBrowserSignins(deps: BrowserSigninsDeps): BrowserSigninsService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);
  const random = deps.random ?? ((bytes: Uint8Array) => crypto.getRandomValues(bytes));
  const log = deps.log ?? (() => undefined);

  const seal = (workspaceId: string, signinId: string, cookies: readonly BrowserCookie[]) =>
    deps.sealer.seal(signinAssociatedData(workspaceId, signinId), JSON.stringify(cookies));

  return {
    startSave: (actor, input) =>
      read(actor, "start a browser sign-in", async ({ tx, caller, now }) => {
        requireManager(caller, "save browser sign-ins");

        const label = labelOf(input.label);
        const { url, site } = siteOf(input.signin_url);
        const account = accountOf(input.account);

        let signinId: string | null = null;

        if (input.signin_id !== undefined) {
          signinId = requireId(ID_PREFIXES.browser_signin, input.signin_id, "sign-in");

          const row = await signinRow(tx, caller.workspaceId, signinId);

          if (!row) throw notFound("browser sign-in");

          if (!sitesOf(row).includes(site))
            throw invalid(`Sign in again on ${sitesOf(row).join(", ")}.`);
        }

        const code = `${BROWSER_SIGNIN_CODE_PREFIX}_${base64url(random(new Uint8Array(32)))}`;

        const pending: PendingSave = {
          workspaceId: caller.workspaceId,
          userId: caller.userId,
          site,
          signinId,
          label,
          account,
          signinUrl: url,
        };

        await deps.kv.set(codeKey(code), JSON.stringify(pending), BROWSER_SIGNIN_CODE_TTL_SECONDS);

        return {
          code,
          expires_at: new Date(
            now.getTime() + BROWSER_SIGNIN_CODE_TTL_SECONDS * 1000,
          ).toISOString(),
          site,
        };
      }),

    save: (input) =>
      Effect.gen(function* () {
        const pending = input.code.startsWith(`${BROWSER_SIGNIN_CODE_PREFIX}_`)
          ? yield* Effect.promise(() => deps.kv.take(codeKey(input.code))).pipe(
              Effect.map((stored) =>
                stored === null ? null : Option.getOrNull(decodePending(stored)),
              ),
            )
          : null;

        if (pending === null)
          return yield* new Unauthorized({
            message: "The sign-in code is not valid. Start saving the sign-in again.",
          });

        const sites = [pending.site];
        let pageHost = "";

        try {
          pageHost = new URL(input.url).hostname;
        } catch {
          // An unreadable page address fails the check below.
        }

        if (!hostInSites(pageHost, sites))
          return yield* new Invalid({ message: `Open ${pending.site} in the browser first.` });

        const cookies = cookiesFor(input.cookies, sites);

        if (cookies.length === 0)
          return yield* new Invalid({
            message: `There is no sign-in for ${pending.site} in this browser yet. Sign in, then save again.`,
          });

        const signinId = pending.signinId ?? deps.newId(ID_PREFIXES.browser_signin);
        const sealed = yield* Effect.promise(() => seal(pending.workspaceId, signinId, cookies));

        const written = yield* write(
          { userId: pending.userId, activeWorkspaceId: pending.workspaceId },
          "save a browser sign-in",
          async ({ tx, caller, now, event }) => {
            requireManager(caller, "save browser sign-ins");

            if (pending.signinId === null) {
              await tx.orm.public.BrowserSignin.create({
                id: signinId,
                workspaceId: caller.workspaceId,
                ownerUserId: caller.userId,
                label: pending.label,
                sites,
                signinUrl: pending.signinUrl,
                account: pending.account,
                sealed,
                status: "active",
                createdAt: now,
                updatedAt: now,
              });

              return { restored: false };
            }

            const row = await signinRow(tx, caller.workspaceId, signinId);

            if (!row) throw notFound("browser sign-in");

            await tx.orm.public.BrowserSignin.where({ id: signinId }).update({
              sealed,
              status: "active",
              ownerUserId: caller.userId,
              account: pending.account ?? row.account,
              // Saved again: the next run is its first, which tells whether its site keeps the
              // session to this computer.
              lastUsedAt: null,
              updatedAt: now,
            });

            if (row.status === "active") return { restored: false };

            await event({
              type: "browser_signin.restored",
              subjectId: signinId,
              payload: {},
              dedupeKey: DEDUPE_KEYS.signinRestored(signinId, now),
            });

            return { restored: true };
          },
        ).pipe(
          Effect.catch((error) =>
            Effect.fail(
              error instanceof Invalid ? error : new Unauthorized({ message: error.message }),
            ),
          ),
        );

        if (written.result.restored) {
          yield* Effect.promise(() =>
            deps.captureRuns.resumeSignin(pending.workspaceId, signinId).catch((cause) => {
              log("browser sign-ins: resuming waiting captures failed", cause);
            }),
          );
        }

        return { id: signinId, txid: written.txid };
      }),

    remove: (actor, id) =>
      write(actor, "remove a browser sign-in", async ({ tx, caller, event }) => {
        requireManager(caller, "remove browser sign-ins");
        requireId(ID_PREFIXES.browser_signin, id, "sign-in");

        const removed = await tx.orm.public.BrowserSignin.where({
          workspaceId: caller.workspaceId,
          id,
        }).delete();

        if (removed === null) throw notFound("browser sign-in");

        await event({ type: "browser_signin.removed", subjectId: id, payload: {} });
      }).pipe(Effect.map(txidOf)),

    forSchedule: async ({ workspaceId, userId, site, signinUrl }) => {
      const id = deps.newId(ID_PREFIXES.browser_signin);
      const now = deps.now();
      const sealed = await seal(workspaceId, id, []);

      await deps.db.transaction((tx) =>
        tx.orm.public.BrowserSignin.create({
          id,
          workspaceId,
          ownerUserId: userId,
          label: site,
          sites: [site],
          signinUrl,
          account: null,
          sealed,
          status: "active",
          runner: "desktop",
          createdAt: now,
          updatedAt: now,
        }),
      );

      return id;
    },

    setRunner: (actor, id, runner) =>
      write(actor, "choose where a browser sign-in's captures run", async ({ tx, caller, now }) => {
        requireManager(caller, "choose where browser sign-ins run");
        requireId(ID_PREFIXES.browser_signin, id, "sign-in");

        const updated = await tx.orm.public.BrowserSignin.where({
          workspaceId: caller.workspaceId,
          id,
        }).update({ runner, updatedAt: now });

        if (updated === null) throw notFound("browser sign-in");
      }).pipe(Effect.map(txidOf)),

    open: async (workspaceId, signinId) => {
      if (!isRecordId(ID_PREFIXES.browser_signin, signinId)) return null;

      const row = await deps.db.transaction(async (tx) => {
        const found = await signinRow(tx, workspaceId, signinId);

        if (!found?.ownerUserId || found.status === "paused") return found;

        // An owner who left the workspace pauses their sign-ins. Removing or leaving pauses them
        // at once (`onMemberRemoved`); this catches a membership deleted any other way.
        const member = await tx.orm.public.Member.where({
          organizationId: workspaceId,
          userId: found.ownerUserId,
        }).first();

        if (member) return found;

        await tx.orm.public.BrowserSignin.where({ id: signinId }).update({ status: "paused" });

        return { ...found, status: "paused" };
      });

      if (!row) return null;

      const plaintext = await deps.sealer.open(
        signinAssociatedData(workspaceId, signinId),
        row.sealed,
      );

      const cookies = Option.getOrNull(decodeCookies(plaintext));

      if (cookies === null) throw new Error("A browser sign-in's cookies are not readable.");

      return {
        id: row.id,
        workspaceId: row.workspaceId,
        ownerUserId: row.ownerUserId,
        label: row.label,
        sites: sitesOf(row),
        account: row.account,
        status: statusOf(row),
        runner: row.runner === "desktop" ? "desktop" : "sandbox",
        fresh: row.lastUsedAt === null,
        cookies,
      };
    },

    useDesktop: async (workspaceId, signinId) => {
      await deps.db.transaction((tx) =>
        tx.orm.public.BrowserSignin.where({ workspaceId, id: signinId }).update({
          runner: "desktop",
        }),
      );
    },

    saveRotated: async (workspaceId, signinId, cookies) => {
      await deps.db.transaction(async (tx) => {
        const row = await signinRow(tx, workspaceId, signinId);

        if (!row) return;

        const kept = cookiesFor(cookies, sitesOf(row));
        const now = deps.now();

        await tx.orm.public.BrowserSignin.where({ id: signinId }).update(
          kept.length === 0
            ? { lastUsedAt: now }
            : { sealed: await seal(workspaceId, signinId, kept), lastUsedAt: now },
        );
      });
    },

    markLost: async (workspaceId, signinId) => {
      const { result: lost } = await transactWithTxid(deps.db, async (tx) => {
        const row = await signinRow(tx, workspaceId, signinId);

        if (!row || row.status === "needs_login") return false;

        const now = deps.now();

        await tx.orm.public.BrowserSignin.where({ id: signinId }).update({
          status: "needs_login",
          lostAt: now,
          updatedAt: now,
        });

        await deps.hub.record(tx, {
          workspaceId,
          type: "browser_signin.lost",
          subjectId: signinId,
          payload: {},
          dedupeKey: DEDUPE_KEYS.signinLost(signinId, now),
          actorUserId: null,
        });

        return true;
      });

      if (lost) deps.hub.wake();
    },

    remind: async (workspaceId, signinId) => {
      await deps.db.transaction((tx) =>
        tx.orm.public.BrowserSignin.where({
          workspaceId,
          id: signinId,
          status: "needs_login",
        }).update({ updatedAt: deps.now() }),
      );
    },

    markWorking: async (workspaceId, signinId) => {
      const { result: restored } = await transactWithTxid(deps.db, async (tx) => {
        const row = await signinRow(tx, workspaceId, signinId);

        if (row?.status !== "needs_login") return false;

        const now = deps.now();

        await tx.orm.public.BrowserSignin.where({ id: signinId }).update({
          status: "active",
          lastUsedAt: now,
          updatedAt: now,
        });

        await deps.hub.record(tx, {
          workspaceId,
          type: "browser_signin.restored",
          subjectId: signinId,
          payload: {},
          dedupeKey: DEDUPE_KEYS.signinRestored(signinId, now),
          actorUserId: null,
        });

        return true;
      });

      if (!restored) return;

      deps.hub.wake();
      await deps.captureRuns.resumeSignin(workspaceId, signinId);
    },
  };
}

export class BrowserSignins extends Context.Service<BrowserSignins, BrowserSigninsService>()(
  "@comp/api/services/BrowserSignins",
) {
  static readonly layer = Layer.effect(
    BrowserSignins,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const kit = yield* ComplianceKit;
      const kv = yield* KvService;
      const captureRuns = yield* CaptureRunsService;

      return makeBrowserSignins({
        ...kit,
        kv,
        sealer: createCredentialSealer(Redacted.value(config.authSecret), SEALER_PURPOSE),
        captureRuns,
        log: (message, cause) => void Effect.runFork(Effect.logWarning(message, cause)),
      });
    }),
  ).pipe(Layer.provide([ComplianceKit.layer, KvService.layer, CaptureRunsService.layer]));
}
