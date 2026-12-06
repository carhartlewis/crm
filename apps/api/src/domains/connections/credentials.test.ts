import { describe, expect, test } from "bun:test";
import { symmetricEncrypt } from "better-auth/crypto";
import { Cause, Effect, Exit } from "effect";
import { StoreError } from "../../platform/failures.ts";
import { sealText } from "./credentials-adapter.ts";
import {
  connectionAssociatedData,
  createCredentialSealer,
  type CredentialSealer,
  isSealed,
  type LegacyCipher,
  legacyCipher,
  openStoredCredential,
  sealCredential,
  upgradeLegacyCredential,
} from "./credentials.ts";

/** Opens a stored value as the service does; a value that does not open rejects. */
const openCredential = (
  sealer: CredentialSealer,
  legacy: LegacyCipher,
  workspaceId: string,
  connectionId: string,
  stored: string,
) => Effect.runPromise(openStoredCredential(sealer, legacy, workspaceId, connectionId, stored));

const SECRET = "a-better-auth-secret-of-at-least-32-chars";

describe("credential sealing (spec 9.1.3)", () => {
  test("seals with AES-256-GCM and opens only for its own connection", async () => {
    const sealer = createCredentialSealer(SECRET);

    const sealed = await sealCredential(sealer, "ws_1", "cnx_1", {
      kind: "aws-role",
      roleArn: "arn:aws:iam::123456789012:role/r",
      externalId: "external-id-external-id-external-id",
    });

    expect(isSealed(sealed)).toBe(true);
    expect(sealed).not.toContain("external-id");

    const opened = await openCredential(sealer, legacyCipher(SECRET), "ws_1", "cnx_1", sealed);

    expect(opened).toEqual({
      credential: {
        kind: "aws-role",
        roleArn: "arn:aws:iam::123456789012:role/r",
        externalId: "external-id-external-id-external-id",
      },
      resealed: null,
    });

    // Another connection, another workspace, or another secret cannot open it.
    await expect(
      openCredential(sealer, legacyCipher(SECRET), "ws_1", "cnx_2", sealed),
    ).rejects.toThrow();
    await expect(
      openCredential(sealer, legacyCipher(SECRET), "ws_2", "cnx_1", sealed),
    ).rejects.toThrow();
    await expect(
      createCredentialSealer(`${SECRET}-rotated`).open(
        connectionAssociatedData("ws_1", "cnx_1"),
        sealed,
      ),
    ).rejects.toThrow();
  });

  test("a different purpose derives a different key", async () => {
    const sealed = await createCredentialSealer(SECRET).seal("connection:ws:cnx", "text");

    await expect(
      createCredentialSealer(SECRET, "another-purpose").open("connection:ws:cnx", sealed),
    ).rejects.toThrow();
  });

  test("a phase 1 Slack row (better-auth's cipher, a bare bot token) is wrapped and sealed again", async () => {
    const sealer = createCredentialSealer(SECRET);
    const legacy = await symmetricEncrypt({ key: SECRET, data: "xoxb-1-abc" });

    const opened = await openCredential(sealer, legacyCipher(SECRET), "ws_1", "cnx_1", legacy);

    expect(opened.credential).toEqual({
      kind: "oauth",
      client: "slack",
      tokens: { access_token: "xoxb-1-abc", token_type: "bot" },
    });
    expect(opened.resealed && isSealed(opened.resealed)).toBe(true);
    expect(opened.resealed).not.toContain("xoxb");

    const again = await openCredential(
      sealer,
      legacyCipher(SECRET),
      "ws_1",
      "cnx_1",
      opened.resealed ?? "",
    );

    expect(again).toEqual({ credential: opened.credential, resealed: null });
  });

  test("a phase 1 MCP row becomes an mcp-oauth credential; plaintext is refused", async () => {
    const json = JSON.stringify({
      tokens: { access_token: "a", token_type: "Bearer" },
      client: { client_id: "c" },
    });

    const sealer = createCredentialSealer(SECRET);
    const legacy = await symmetricEncrypt({ key: SECRET, data: json });
    const opened = await openCredential(sealer, legacyCipher(SECRET), "ws", "cnx", legacy);

    expect(opened.credential).toMatchObject({
      kind: "mcp-oauth",
      tokens: { access_token: "a" },
      client: { client_id: "c" },
    });

    // Plain JSON in the column opens for no connection, even a credential's own shape.
    for (const plain of [
      json,
      JSON.stringify({
        kind: "aws-role",
        roleArn: "arn:aws:iam::123456789012:role/r",
        externalId: "an-external-id-someone-chose-0000000",
      }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- two stored forms, in turn.
      await expect(
        openCredential(sealer, legacyCipher(SECRET), "ws", "cnx", plain),
      ).rejects.toThrow();
    }
  });

  test("text that is no credential is refused", async () => {
    expect(upgradeLegacyCredential("hello")).toBeNull();
    expect(upgradeLegacyCredential('{"kind":"nope"}')).toBeNull();

    await expect(
      openCredential(createCredentialSealer(SECRET), legacyCipher(SECRET), "ws", "cnx", "junk"),
    ).rejects.toThrow();
  });

  test("a seal that rejects is a StoreError, never an answer", async () => {
    // Empty associated data is a caller's bug: the sealer rejects it.
    const exit = await Effect.runPromiseExit(
      sealText(createCredentialSealer(SECRET), "", "plaintext"),
    );

    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(StoreError);
  });
});
