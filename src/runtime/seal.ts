import { execFile } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { dataFolder } from "@wrkrsh/multibots-runtime/connect";

// What must stay on this computer, such as a sign-in or a server's key, is
// sealed with a key the system keychain keeps: the login keychain on macOS,
// the Secret Service on Linux, and on Windows a file only the user's
// Windows sign-in opens (DPAPI). Linux without a keyring has no keychain,
// so there it is a file only the user can read, as Codex keeps its sign-in.

// A sealed file: these bytes, a nonce, the tag and the text, sealed with
// AES-256-GCM. A file that starts with `{` is unsealed JSON; any other was
// sealed by the Multibots app before the runtime, with Electron's
// safeStorage, which only that app opens (`handedOver`).
const magic = Buffer.from("MBS1");

const exec = (file: string, args: string[], input?: string) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { windowsHide: true },
      (error, stdout, stderr) =>
        error
          ? reject(new Error(stderr.trim() || error.message))
          : resolve(stdout),
    );
    child.stdin?.end(input ?? "");
  });

// The key of one data folder, as the keychain knows it.
const account = () => createHash("sha256").update(dataFolder()).digest("hex");

// Where the keychain keeps the key; null without one, as on Linux without
// a keyring.
const keychains: Record<
  string,
  { get(): Promise<string | null>; set(key: string): Promise<void> } | null
> = {
  darwin: {
    get: () =>
      exec("security", [
        "find-generic-password",
        "-s",
        "Multibots",
        "-a",
        account(),
        "-w",
      ]).then(
        (key) => key.trim() || null,
        () => null,
      ),
    // Through security's own prompt, so the key never shows in a process
    // list.
    set: (key) =>
      exec(
        "security",
        ["-i"],
        `add-generic-password -U -s Multibots -l "Multibots runtime" -a ${account()} -w ${key}\n`,
      ).then(() => {}),
  },
  linux: {
    get: () =>
      exec("secret-tool", [
        "lookup",
        "application",
        "multibots",
        "folder",
        account(),
      ]).then(
        (key) => key.trim() || null,
        () => null,
      ),
    set: (key) =>
      exec(
        "secret-tool",
        [
          "store",
          "--label=Multibots runtime",
          "application",
          "multibots",
          "folder",
          account(),
        ],
        key,
      ).then(() => {}),
  },
  win32: {
    get: async () => {
      const sealed = await readFile(
        join(dataFolder(), "runtime.key"),
        "utf8",
      ).catch(() => null);
      if (!sealed) return null;
      return (
        await exec(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "Add-Type -AssemblyName System.Security; [Text.Encoding]::ASCII.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()), $null, 'CurrentUser'))",
          ],
          sealed,
        )
      ).trim();
    },
    set: async (key) => {
      const sealed = await exec(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::ASCII.GetBytes([Console]::In.ReadToEnd().Trim()), $null, 'CurrentUser'))",
        ],
        key,
      );
      await writeFile(join(dataFolder(), "runtime.key"), sealed.trim(), {
        mode: 0o600,
      });
    },
  },
};

// The key, made the first time; null where there is no keychain.
let loaded: Promise<Buffer | null> | null = null;
const sealingKey = () =>
  (loaded ??= (async () => {
    const keychain = keychains[process.platform];
    if (!keychain) return null;
    const saved = await keychain.get();
    if (saved) return Buffer.from(saved, "hex");
    const made = randomBytes(32).toString("hex");
    try {
      await keychain.set(made);
    } catch (error) {
      // Linux without a keyring keeps what it seals in files only the
      // user reads.
      if (process.platform === "linux") return null;
      throw error;
    }
    if ((await keychain.get()) !== made)
      throw new Error("The system keychain didn't keep Multibots' key.");
    return Buffer.from(made, "hex");
  })());

const seal = async (text: string) => {
  const key = await sealingKey();
  if (!key) return Buffer.from(text);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(text), cipher.final()]);
  return Buffer.concat([magic, nonce, cipher.getAuthTag(), body]);
};

// Whether a file's bytes were sealed by the Multibots app before the
// runtime: neither JSON nor sealed here.
export const sealedByApp = (saved: Buffer) =>
  saved[0] !== 0x7b && !saved.subarray(0, magic.length).equals(magic);

// What a sealed file holds, from its bytes.
export const unseal = async <T>(saved: Buffer) => {
  if (saved[0] === 0x7b) return JSON.parse(saved.toString()) as T;
  if (sealedByApp(saved))
    throw new Error(
      "This was sealed by the Multibots app. Open Multibots to hand it over.",
    );
  const key = await sealingKey();
  if (!key) throw new Error("This computer's keychain is gone.");
  const at = magic.length;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    saved.subarray(at, at + 12),
  );
  decipher.setAuthTag(saved.subarray(at + 12, at + 28));
  return JSON.parse(
    Buffer.concat([
      decipher.update(saved.subarray(at + 28)),
      decipher.final(),
    ]).toString(),
  ) as T;
};

export const readSealed = async <T>(file: string): Promise<T | null> => {
  const saved = await readFile(file).catch(() => null);
  return saved ? unseal<T>(saved) : null;
};

// Each file's writes and its removal, in the order they were asked for.
const writes = new Map<string, Promise<unknown>>();
const inTurn = (file: string, make: () => Promise<unknown>) => {
  const made = (writes.get(file) ?? Promise.resolve())
    .catch(() => {})
    .then(make);
  writes.set(file, made);
  return made;
};

// Written whole or not at all, so one cut short when the runtime is killed
// leaves the one before.
export const writeSealed = (file: string, value: unknown) => {
  const text = JSON.stringify(value);
  return inTurn(file, async () => {
    await writeFile(`${file}.tmp`, await seal(text), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  });
};

// Removed after the writes asked for before, so none of them brings it back,
// with what a write cut short left.
export const removeSealed = (file: string) =>
  inTurn(file, async () => {
    await rm(`${file}.tmp`, { force: true });
    await rm(file, { force: true });
  });

// The files of a data folder that may be sealed: the computer's own, and
// each bot's.
export const sealedFiles = async (home: string) => [
  ...[
    "chatgpt.json",
    "own-models.json",
    "pairing.json",
    "plugins.json",
    "webhooks.json",
  ],
  ...(
    await readdir(join(home, "bots"), { withFileTypes: true }).catch(() => [])
  )
    .filter((entry) => entry.isDirectory())
    .map((entry) => `bots/${entry.name}/webhooks.sealed`),
];

// Those still sealed by the Multibots app, which its identity alone opens.
export const appSealed = async (home: string) => {
  const left: string[] = [];
  for (const path of await sealedFiles(home)) {
    const saved = await readFile(join(home, path)).catch(() => null);
    if (saved?.length && sealedByApp(saved)) left.push(path);
  }
  return left;
};
