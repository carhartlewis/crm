import { DEDUPE_KEYS } from "@comp/core/events";
import type { BrowserCookie } from "@comp/core/evidence-capture";
import { ID_PREFIXES } from "@comp/core/ids";
import type { Kv } from "@comp/core/kv";
import { Option } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { type DbTx, transactWithTxid } from "../../platform/txid.ts";
import { notFound, requireId, requireManager, invalid } from "../compliance/context.ts";
import { type ComplianceDeps, complianceRead, complianceWrite } from "../compliance/context-pg.ts";
import type { CredentialSealer } from "../connections/credentials.ts";
import {
  accountOf,
  cookiesFor,
  decodeCookies,
  labelOf,
  type PendingSave,
  siteOf,
  signinAssociatedData,
  sitesOf,
  statusOf,
} from "./browser-signins-rules.ts";
import type { BrowserSigninsStoreService } from "./browser-signins-store.ts";

/**
 * The adapter of `BrowserSigninsStore` (ADR 0058, ADR 0062): rows through Prisma, codes in
 * Redis, cookies sealed with AES-256-GCM (the connection sealer, purpose `browser-signin`) and
 * bound to `browser-signin:<workspaceId>:<signinId>`.
 */

const signinRow = (tx: DbTx, workspaceId: string, id: string) =>
  tx.orm.public.BrowserSignin.where({ workspaceId, id }).first();

export function pgBrowserSigninsStore(
  deps: ComplianceDeps,
  kv: Pick<Kv, "set" | "take">,
  sealer: CredentialSealer,
): BrowserSigninsStoreService {
  const write = complianceWrite(deps);
  const read = complianceRead(deps);

  const seal = (workspaceId: string, signinId: string, cookies: readonly BrowserCookie[]) =>
    sealer.seal(signinAssociatedData(workspaceId, signinId), JSON.stringify(cookies));

  /** Sets a sign-in's status in one transaction with its hub event; whether it changed. */
  const transition = async (
    workspaceId: string,
    signinId: string,
    now: Date,
    change: "lost" | "restored",
  ) => {
    const { result: changed } = await transactWithTxid(deps.db, async (tx) => {
      const row = await signinRow(tx, workspaceId, signinId);

      if (change === "lost" ? !row || row.status === "needs_login" : row?.status !== "needs_login")
        return false;

      await tx.orm.public.BrowserSignin.where({ id: signinId }).update(
        change === "lost"
          ? { status: "needs_login", lostAt: now, updatedAt: now }
          : { status: "active", lastUsedAt: now, updatedAt: now },
      );

      await deps.hub.record(tx, {
        workspaceId,
        type: change === "lost" ? "browser_signin.lost" : "browser_signin.restored",
        subjectId: signinId,
        payload: {},
        dedupeKey:
          change === "lost"
            ? DEDUPE_KEYS.signinLost(signinId, now)
            : DEDUPE_KEYS.signinRestored(signinId, now),
        actorUserId: null,
      });

      return true;
    });

    if (changed) deps.hub.wake();

    return changed;
  };

  return {
    prepareSave: (actor, input) =>
      read(actor, "start a browser sign-in", async ({ tx, caller }) => {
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

        return {
          workspaceId: caller.workspaceId,
          userId: caller.userId,
          site,
          signinId,
          label,
          account,
          signinUrl: url,
        };
      }),

    putCode: (key, pending, ttlSeconds) =>
      storeCall("browserSignins.putCode", () => kv.set(key, JSON.stringify(pending), ttlSeconds)),

    takeCode: (key) => storeCall("browserSignins.takeCode", () => kv.take(key)),

    seal: (workspaceId, signinId, cookies) =>
      storeCall("browserSignins.seal", () => seal(workspaceId, signinId, cookies)),

    saveSealed: (pending: PendingSave, signinId, sealed) =>
      write(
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
              sites: [pending.site],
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
      ),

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
      }),

    setRunner: (actor, id, runner) =>
      write(actor, "choose where a browser sign-in's captures run", async ({ tx, caller, now }) => {
        requireManager(caller, "choose where browser sign-ins run");
        requireId(ID_PREFIXES.browser_signin, id, "sign-in");

        const updated = await tx.orm.public.BrowserSignin.where({
          workspaceId: caller.workspaceId,
          id,
        }).update({ runner, updatedAt: now });

        if (updated === null) throw notFound("browser sign-in");
      }),

    createForSchedule: (signin) =>
      storeCall("browserSignins.createForSchedule", async () => {
        await deps.db.transaction((tx) =>
          tx.orm.public.BrowserSignin.create({
            id: signin.id,
            workspaceId: signin.workspaceId,
            ownerUserId: signin.userId,
            label: signin.site,
            sites: [signin.site],
            signinUrl: signin.signinUrl,
            account: null,
            sealed: signin.sealed,
            status: "active",
            runner: "desktop",
            createdAt: signin.now,
            updatedAt: signin.now,
          }),
        );
      }),

    open: (workspaceId, signinId) =>
      storeCall("browserSignins.open", async () => {
        const row = await deps.db.transaction(async (tx) => {
          const found = await signinRow(tx, workspaceId, signinId);

          if (!found?.ownerUserId || found.status === "paused") return found;

          // An owner who left the workspace pauses their sign-ins. Removing or leaving pauses
          // them at once (`onMemberRemoved`); this catches a membership deleted any other way.
          const member = await tx.orm.public.Member.where({
            organizationId: workspaceId,
            userId: found.ownerUserId,
          }).first();

          if (member) return found;

          await tx.orm.public.BrowserSignin.where({ id: signinId }).update({ status: "paused" });

          return { ...found, status: "paused" };
        });

        if (!row) return null;

        const plaintext = await sealer.open(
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
      }),

    useDesktop: (workspaceId, signinId) =>
      storeCall("browserSignins.useDesktop", async () => {
        await deps.db.transaction((tx) =>
          tx.orm.public.BrowserSignin.where({ workspaceId, id: signinId }).update({
            runner: "desktop",
          }),
        );
      }),

    saveRotated: (workspaceId, signinId, cookies, now) =>
      storeCall("browserSignins.saveRotated", async () => {
        await deps.db.transaction(async (tx) => {
          const row = await signinRow(tx, workspaceId, signinId);

          if (!row) return;

          const kept = cookiesFor(cookies, sitesOf(row));

          await tx.orm.public.BrowserSignin.where({ id: signinId }).update(
            kept.length === 0
              ? { lastUsedAt: now }
              : { sealed: await seal(workspaceId, signinId, kept), lastUsedAt: now },
          );
        });
      }),

    markLost: (workspaceId, signinId, now) =>
      storeCall("browserSignins.markLost", () => transition(workspaceId, signinId, now, "lost")),

    remind: (workspaceId, signinId, now) =>
      storeCall("browserSignins.remind", async () => {
        await deps.db.transaction((tx) =>
          tx.orm.public.BrowserSignin.where({
            workspaceId,
            id: signinId,
            status: "needs_login",
          }).update({ updatedAt: now }),
        );
      }),

    markWorking: (workspaceId, signinId, now) =>
      storeCall("browserSignins.markWorking", () =>
        transition(workspaceId, signinId, now, "restored"),
      ),
  };
}
