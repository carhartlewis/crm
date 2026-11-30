import { createHash, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

function key(secret: string) {
  if (secret.length < 32)
    throw new Error("Browser sessions require a secret of at least 32 characters");

  return createHash("sha256").update(secret).digest();
}

export function encryptBrowserValue(value: string, secret: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), nonce);
  const bytes = Buffer.concat([cipher.update(value), cipher.final()]);

  return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString("base64");
}

export function decryptBrowserValue(value: string, secret: string) {
  const bytes = Buffer.from(value, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key(secret), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));

  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
}
