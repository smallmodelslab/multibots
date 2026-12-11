/** A file that can't be previewed, its message a sentence for the reader. */
export class Unreadable extends Error {}

export const damaged = "This file can’t be read. It may be damaged.";
export const locked = "This file is locked with a password.";

/** Throws for an Office file with a password: those are an older kind of
    container holding the encrypted file. */
export function refuseLocked(bytes: ArrayBuffer) {
  if (
    bytes.byteLength > 8 &&
    new DataView(bytes).getUint32(0) === 0xd0cf11e0 &&
    new TextDecoder("utf-16le").decode(bytes).includes("EncryptedPackage")
  )
    throw new Unreadable(locked);
}

/** Text in whichever encoding it is in, as far as `limit` bytes. */
export function decode(bytes: ArrayBuffer, limit = Infinity): string {
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, limit));
  const utf16 =
    (head[0] === 0xff && head[1] === 0xfe && "utf-16le") ||
    (head[0] === 0xfe && head[1] === 0xff && "utf-16be");
  if (utf16) return new TextDecoder(utf16).decode(head);
  if (head.includes(0)) throw new Unreadable("This file isn’t text.");
  try {
    // Streaming, so a character cut by the limit is dropped, not an error.
    return new TextDecoder("utf-8", { fatal: true }).decode(head, {
      stream: true,
    });
  } catch {
    return new TextDecoder("windows-1252").decode(head);
  }
}
