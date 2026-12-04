import { TrustCenterContent } from "@comp/core/api";
import type { Db } from "@comp/core/db";
import { Schema } from "effect";
import type { DbTx } from "../txid.ts";

/**
 * What a trust center shows (spec 9.7), read from current rows: each active framework with the
 * controls of its eligible claims whose control still passes (a claim waits for its sync, the
 * control's state does not), the subprocessors (vendors with `is_subprocessor` that are not
 * archived) and the published policies. The `trust-claims` listener compares it with the live
 * site to mark it stale; publishing copies it into `trust_center.content`. Every list has a fixed
 * order, so the same rows always give the same content.
 */

/** What the content reads through: a transaction, or the client outside one. */
export type Reader = Pick<Db, "orm"> | Pick<DbTx, "orm">;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function readTrustContent(
  db: Reader,
  workspaceId: string,
): Promise<TrustCenterContent> {
  const orm = db.orm.public;

  const frameworks = await orm.Framework.where({ workspaceId, status: "active" })
    .select("id", "key", "name", "sort")
    .all();

  const claims =
    frameworks.length === 0
      ? []
      : await orm.TrustClaim.where({ workspaceId, eligible: true })
          .where((row) => row.frameworkId.in(frameworks.map((framework) => framework.id)))
          .select("frameworkId", "controlId")
          .all();

  const controlIds = [...new Set(claims.map((claim) => claim.controlId))];

  const controls =
    controlIds.length === 0
      ? []
      : await orm.Control.where({ workspaceId, state: "passing" })
          .where((row) => row.id.in(controlIds))
          .select("id", "scfId", "name")
          .all();

  const controlById = new Map(controls.map((control) => [control.id, control]));

  const vendors = await orm.Vendor.where({ workspaceId, isSubprocessor: true })
    .where((row) => row.status.neq("archived"))
    .select("id", "name", "domain", "logo", "dataShared")
    .all();

  const policies = await orm.Policy.where({ workspaceId, status: "published" })
    .select("id", "name", "publishedVersionId", "updatedAt")
    .all();

  const versionIds = policies.flatMap((policy) =>
    policy.publishedVersionId ? [policy.publishedVersionId] : [],
  );

  const versions =
    versionIds.length === 0
      ? []
      : await orm.PolicyVersion.where((row) => row.id.in(versionIds))
          .select("id", "publishedAt")
          .all();

  const publishedAt = new Map(versions.map((version) => [version.id, version.publishedAt]));

  return {
    frameworks: frameworks
      .toSorted((a, b) => a.sort - b.sort || byText(a.id, b.id))
      .map((framework) => ({
        framework_id: framework.id,
        key: framework.key,
        name: framework.name,
        controls: claims
          .filter((claim) => claim.frameworkId === framework.id)
          .flatMap((claim) => {
            const control = controlById.get(claim.controlId);

            return control
              ? [{ control_id: control.id, scf_id: control.scfId, name: control.name }]
              : [];
          })
          .toSorted((a, b) => byText(a.scf_id, b.scf_id)),
      })),
    subprocessors: vendors
      .map((vendor) => ({
        vendor_id: vendor.id,
        name: vendor.name,
        domain: vendor.domain,
        logo: vendor.logo,
        data_shared: [...vendor.dataShared],
      }))
      .toSorted((a, b) => byText(a.name, b.name) || byText(a.vendor_id, b.vendor_id)),
    policies: policies
      .map((policy) => ({
        policy_id: policy.id,
        name: policy.name,
        published_at: (
          (policy.publishedVersionId ? publishedAt.get(policy.publishedVersionId) : null) ??
          policy.updatedAt
        ).toISOString(),
      }))
      .toSorted((a, b) => byText(a.name, b.name) || byText(a.policy_id, b.policy_id)),
  };
}

/** The stored content of a published site; none when it does not decode. */
export const decodeTrustContent = Schema.decodeUnknownOption(TrustCenterContent);

/** Whether publishing `next` would change a site that shows `live`; jsonb's key order does not count. */
export const sameTrustContent = Schema.toEquivalence(TrustCenterContent);

/** Whether the live content shows the control under the framework: a claim the site makes. */
export function shows(live: TrustCenterContent, frameworkId: string, controlId: string) {
  return live.frameworks.some(
    (framework) =>
      framework.framework_id === frameworkId &&
      framework.controls.some((control) => control.control_id === controlId),
  );
}
