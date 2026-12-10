import { execFile } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { dataFolder } from "@wrkrsh/multibots-runtime/connect";

// What must stay on this computer, such as a sign-in or a server's key, is
// sealed with a key the system keychain keeps: the login keychain on macOS,
// the Secret Service on Linux, and on Windows a file only the user's
// Windows sign-in opens (DPAPI). Linux with no Secret Service at all has no
// keychain, so there it is a file only the user can read, as Codex keeps
// its sign-in; one whose keyring is locked or failing is refused instead,
// and nothing sealed with a key is ever written again without it.

// A sealed file: these bytes, a nonce, the tag and the text, sealed with
// AES-256-GCM. A file that starts with `{` is unsealed JSON; any other was
// sealed by the Multibots app before the runtime, with Electron's
// safeStorage, which only that app opens: the runtime reads it as absent and
// never writes over it unasked, until the app hands it over (`handOver`) or
// the user saves a new one.
const magic = Buffer.from("MBS1");

// A program's output, or why it failed: its exit code, what it said, and
// whether it is missing.
class Failed extends Error {
  constructor(
    readonly code: number | string | undefined,
    readonly said: string,
  ) {
    super(said || `exited with ${code}`);
  }
}
const exec = (file: string, args: string[], input?: string) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { windowsHide: true },
      (error, stdout, stderr) =>
        error
          ? reject(
              new Failed(
                (error as NodeJS.ErrnoException).code ?? undefined,
                stderr.trim(),
              ),
            )
          : resolve(stdout),
    );
    child.stdin?.end(input ?? "");
  });

// The key of one data folder, as the keychain knows it.
const account = () => createHash("sha256").update(dataFolder()).digest("hex");

// No keychain on this computer at all: only Linux with no Secret Service
// running, or no `secret-tool` to reach it.
class NoKeychain extends Error {}

// Where the keychain keeps the key: null when it has none for this data
// folder. Anything else that goes wrong, as a locked keyring, throws.
const keychains: Record<
  string,
  { get(): Promise<string | null>; set(key: string): Promise<void> }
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
        (error: Failed) => {
          // errSecItemNotFound.
          if (error.code === 44) return null;
          throw new Error(`The login keychain didn't open: ${error.message}`);
        },
      ),
    // Through security's own prompt, so the key never shows in a process
    // list.
    set: (key) =>
      exec(
        "security",
        ["-i"],
        `add-generic-password -s Multibots -l "Multibots runtime" -a ${account()} -w ${key}\n`,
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
        async (error: Failed) => {
          if (absent(error)) throw new NoKeychain();
          // Found nothing, or found it in a locked collection: either way
          // it says nothing and exits 1.
          if (error.code === 1 && !error.said) {
            if (await lockedKey())
              throw new Error(
                "Your keyring is locked, and Multibots' key is in it. Unlock it, as signing in to the desktop does, then start Multibots again.",
              );
            return null;
          }
          throw new Error(`The keyring didn't open: ${error.message}`);
        },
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
      ).then(
        () => {},
        (error: Failed) => {
          if (absent(error)) throw new NoKeychain();
          throw new Error(
            `The keyring didn't keep Multibots' key: ${error.message}`,
          );
        },
      ),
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

// No Secret Service to ask: secret-tool is missing, there is no D-Bus
// session, or nothing on it provides one. A keyring that is there but
// doesn't answer, as one that hangs as it starts, is not absent.
const absent = (error: Failed) =>
  error.code === "ENOENT" ||
  (!/Timeout was reached|NoReply/i.test(error.said) &&
    /ServiceUnknown|not provided by any \.service files|autolaunch D-Bus|dbus-launch|Could not connect/i.test(
      error.said,
    ));

// Whether the Secret Service has this data folder's key in a locked
// collection, which `secret-tool lookup` doesn't tell from having none;
// false when it can't be asked.
const lockedKey = async () => {
  const said = await exec("gdbus", [
    "call",
    "--session",
    "--dest",
    "org.freedesktop.secrets",
    "--object-path",
    "/org/freedesktop/secrets",
    "--method",
    "org.freedesktop.Secret.Service.SearchItems",
    `{'application': 'multibots', 'folder': '${account()}'}`,
  ]).catch(() => "");
  // `([unlocked…], [locked…])`, each a list of object paths.
  const locked = /^\((?:@ao )?\[.*?\], (?:@ao )?\[(.*?)\]\)/s.exec(said.trim());
  return Boolean(locked?.[1]?.includes("/"));
};

// The files of this data folder sealed with a key.
const keySealed = async () => {
  const home = dataFolder();
  const found: string[] = [];
  for (const path of await sealedFiles(home)) {
    const saved = await readFile(join(home, path)).catch(() => null);
    if (saved?.subarray(0, magic.length).equals(magic)) found.push(path);
  }
  return found;
};

// The key, made the first time; null where there is no keychain. Never made
// again while files sealed with one remain, and never null for them.
let loaded: Promise<Buffer | null> | null = null;
const sealingKey = () =>
  (loaded ??= (async () => {
    const keychain = keychains[process.platform]!;
    try {
      const saved = await keychain.get();
      if (saved) return Buffer.from(saved, "hex");
      const left = await keySealed();
      if (left.length)
        throw new Error(
          `The system keychain has no Multibots key for ${left.join(", ")}, which were sealed with one. If it is locked, unlock it and start Multibots again; if it was reset, restore it from a backup.`,
        );
      const made = randomBytes(32).toString("hex");
      await keychain.set(made);
      if ((await keychain.get()) !== made)
        throw new Error("The system keychain didn't keep Multibots' key.");
      return Buffer.from(made, "hex");
    } catch (error) {
      if (!(error instanceof NoKeychain)) throw error;
      const left = await keySealed();
      if (left.length)
        throw new Error(
          `${left.join(", ")} were sealed with your keyring, which isn't running. Start it (such as GNOME Keyring), then start Multibots again.`,
        );
      return null;
    }
  })().catch((error: unknown) => {
    // Asked again next time, as once the keychain is unlocked.
    loaded = null;
    throw error;
  }));

const seal = async (file: string, text: string) => {
  const key = await sealingKey();
  if (key) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const body = Buffer.concat([cipher.update(text), cipher.final()]);
    return Buffer.concat([magic, nonce, cipher.getAuthTag(), body]);
  }
  const saved = await readFile(file).catch(() => null);
  if (saved?.subarray(0, magic.length).equals(magic))
    throw new Error(`${file} was sealed with a keyring, so it stays sealed.`);
  return Buffer.from(text);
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

// What a sealed file holds; null when there is none, or only the Multibots
// app's, which the runtime goes without until it is handed over.
export const readSealed = async <T>(file: string): Promise<T | null> => {
  const saved = await readFile(file).catch(() => null);
  return saved && !sealedByApp(saved) ? unseal<T>(saved) : null;
};

// Whether a file is the Multibots app's, still to be handed over.
export const heldByApp = async (file: string) => {
  const saved = await readFile(file).catch(() => null);
  return Boolean(saved?.length && sealedByApp(saved));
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
// leaves the one before. With `check`, the copy is opened again and must
// hold the value before it replaces what was there. A file the Multibots
// app still holds is replaced only when the user saves a new one
// (`replace`), never by what the runtime writes of itself.
export const writeSealed = (
  file: string,
  value: unknown,
  { check = false, replace = false } = {},
) => {
  const text = JSON.stringify(value);
  return inTurn(file, async () => {
    if (!replace && (await heldByApp(file)))
      throw new Error(
        `${basename(file)} is still the Multibots app's. Open the latest Multibots once to hand it over.`,
      );
    const sealed = await seal(file, text);
    await writeFile(`${file}.tmp`, sealed, { mode: 0o600 });
    if (
      check &&
      JSON.stringify(await unseal(await readFile(`${file}.tmp`))) !== text
    ) {
      await rm(`${file}.tmp`, { force: true });
      throw new Error(`${file} didn't read back as it was sealed.`);
    }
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
    "multiwork.json",
    "own-models.json",
    "pairing.json",
    "plugins.json",
    "webhooks.json",
  ],
  ...(
    await readdir(join(home, "bots"), { withFileTypes: true }).catch(() => [])
  )
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      ["webhooks.sealed", "multiwork.sealed"].map(
        (file) => `bots/${entry.name}/${file}`,
      ),
    ),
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
