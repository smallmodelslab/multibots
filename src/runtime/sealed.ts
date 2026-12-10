import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Sealed bytes: these, a nonce, the tag and the text, sealed with
// AES-256-GCM.
export const magic = Buffer.from("MBS1");

export const sealWith = (key: Buffer, text: string) => {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([magic, nonce, cipher.getAuthTag(), body]);
};

export const openWith = (key: Buffer, sealed: Buffer) => {
  const at = magic.length;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    sealed.subarray(at, at + 12),
  );
  decipher.setAuthTag(sealed.subarray(at + 12, at + 28));
  return Buffer.concat([
    decipher.update(sealed.subarray(at + 28)),
    decipher.final(),
  ]).toString();
};
