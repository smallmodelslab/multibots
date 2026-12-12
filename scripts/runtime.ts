import { $ } from "bun";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { gzipSync, inflateRawSync } from "node:zlib";

import {
  executable,
  product,
  releaseTarget,
  target as hostTarget,
} from "@wrkrsh/multibots-runtime/install";

// The runtime's release for this computer's platform, as the release
// workflow makes it: `build` compiles `multibots` with Bun into
// dist-runtime/release, with the Chrome extension and the Multidesktop
// client beside it, and on a Mac the app its bots read and send texts
// through, for the workflow to sign; `multidesktop` alone fetches that
// client into node_modules/.cache/multidesktop, where a runtime run from
// source looks for it; `pack` archives the release folder as the release's
// `multibots-runtime-<version>-<target>.tar.gz` beside its checksum.
// MULTIBOTS_VERSION stamps the version (0.0.0 without),
// MULTIBOTS_RUNTIME_OUT puts both in another folder, and
// MULTIBOTS_RUNTIME_RELEASE=1 marks a signed release build, which reports
// to analytics and installs only signed releases.
//
// The archive is written here rather than by a `tar` on PATH: under Git
// Bash on Windows, GNU tar reads `C:\…` as a remote host.

const root = join(import.meta.dir, "..");
const out = process.env.MULTIBOTS_RUNTIME_OUT || join(root, "dist-runtime");
const release = join(out, "release");
const version = process.env.MULTIBOTS_VERSION || "0.0.0";
// MULTIBOTS_RUNTIME_TARGET builds another platform's release: the Mac
// runner builds the Intel Mac's, which runs here only under Rosetta.
const target = process.env.MULTIBOTS_RUNTIME_TARGET || releaseTarget();
const bunTarget = {
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-apple-darwin": "bun-darwin-x64",
  "x86_64-pc-windows-msvc": "bun-windows-x64",
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
}[target];
if (!bunTarget)
  throw new Error(`Multibots' runtime has no release for ${target}.`);

// The Multidesktop client bots use the screen through
// (src/runtime/computer.ts): the release named here, by each platform's
// archive, as Multidesktop's own release signed it. Multidesktop has none
// for an Intel Mac, whose runtime goes without.
const multidesktop = {
  version: "0.4.10",
  sha256: {
    "aarch64-apple-darwin":
      "ff0c2f0c7cc06a77ca936d226fca6946c8c48098368bb92e48c7db1df00faf68",
    "x86_64-pc-windows-msvc":
      "fe22a7aa5dadee38eaffbabbe1dc896191f9b3250e5d9195636fb02a5142f353",
    "x86_64-unknown-linux-gnu":
      "6bf2c11fb6359059ef72517fa0726729aa34fc2dba677b548543710b381f992c",
  } as Record<string, string | undefined>,
};
// What a desktop that joins no cloud never runs: the cloud, and the app
// that sets a computer up on one.
const unused =
  /^(multidesktop-cloud(\.exe)?|multidesktop-gui\.exe|Multidesktop\.app\/.*)$/;
// Outside out/, which the app's installers pack whole, and each platform's
// apart.
const client = join(root, "node_modules/.cache/multidesktop", target);

// Unpacks a ZIP's files and folders into `into`, leaving out the names
// `skip` matches. A file keeps only whether it runs, and a link is refused.
const unzip = async (archive: Buffer, into: string, skip: RegExp) => {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("The archive is not a ZIP.");
  let at = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left > 0; left--) {
    if (archive.readUInt32LE(at) !== 0x02014b50)
      throw new Error("The ZIP's directory is damaged.");
    const method = archive.readUInt16LE(at + 10);
    const size = archive.readUInt32LE(at + 20);
    const mode = archive.readUInt32LE(at + 38) >>> 16;
    const local = archive.readUInt32LE(at + 42);
    const name = archive.toString(
      "utf8",
      at + 46,
      at + 46 + archive.readUInt16LE(at + 28),
    );
    at +=
      46 +
      archive.readUInt16LE(at + 28) +
      archive.readUInt16LE(at + 30) +
      archive.readUInt16LE(at + 32);
    if (skip.test(name)) continue;
    if (name.startsWith("/") || name.split("/").includes(".."))
      throw new Error(`${name} in the ZIP leads outside it.`);
    if (name.endsWith("/")) {
      await mkdir(join(into, name), { recursive: true });
      continue;
    }
    if ((mode & 0o170000) === 0o120000)
      throw new Error(`${name} in the ZIP is a link.`);
    const data =
      local +
      30 +
      archive.readUInt16LE(local + 26) +
      archive.readUInt16LE(local + 28);
    const packed = archive.subarray(data, data + size);
    if (method !== 0 && method !== 8)
      throw new Error(`${name} in the ZIP is packed another way.`);
    await mkdir(dirname(join(into, name)), { recursive: true });
    await writeFile(
      join(into, name),
      method === 8 ? inflateRawSync(packed) : packed,
      { mode: mode & 0o111 ? 0o755 : 0o644 },
    );
  }
};

// Fetches the Multidesktop client for `target`, once: a note beside it,
// written once it is whole, says which release it is. Answers whether there
// is one.
const fetchClient = async () => {
  const sha256 = multidesktop.sha256[target];
  if (!sha256) return false;
  const fetched = `${client}.json`;
  if (
    existsSync(client) &&
    (await readFile(fetched, "utf8").catch(() => null)) === sha256
  )
    return true;
  const name = `multidesktop-${target}.zip`;
  const answer = await fetch(
    `https://downloads.wrkrsh.com/multidesktop/releases/${multidesktop.version}/${name}`,
  );
  if (!answer.ok)
    throw new Error(`${name} could not be fetched: ${answer.status}.`);
  const archive = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== sha256)
    throw new Error(`${name} is not the release named here.`);
  // Whole before it is in place, also beside another fetch of it.
  const staged = `${client}.${process.pid}`;
  await rm(staged, { force: true, recursive: true });
  await unzip(archive, staged, unused);
  await rm(fetched, { force: true });
  await rm(client, { force: true, recursive: true });
  await rename(staged, client);
  await writeFile(fetched, sha256);
  return true;
};

// Multibots Messages (src/messages-app), signed only for this computer until
// the workflow signs it.
const messagesApp = async () => {
  const source = join(root, "src/messages-app");
  const app = join(release, "Multibots Messages.app");
  const contents = join(app, "Contents");
  const plist = join(contents, "Info.plist");
  await mkdir(join(contents, "MacOS"), { recursive: true });
  await mkdir(join(contents, "Resources"));
  await cp(join(source, "Info.plist"), plist);
  await cp(
    join(root, "build/icon.icns"),
    join(contents, "Resources/icon.icns"),
  );
  for (const key of ["CFBundleShortVersionString", "CFBundleVersion"])
    await $`plutil -replace ${key} -string ${version.split("-")[0]!} ${plist}`;
  const arch = target.startsWith("aarch64") ? "arm64" : "x86_64";
  await $`xcrun swiftc -O -swift-version 5 -target ${arch}-apple-macos12.0 -o ${join(contents, "MacOS/Multibots Messages")} ${join(source, "main.swift")}`;
  await $`codesign --force --options runtime --entitlements ${join(source, "entitlements.plist")} --sign - ${app}`;
};

const build = async () => {
  await rm(out, { force: true, recursive: true });
  await mkdir(release, { recursive: true });
  await $`bun ${join(root, "src/extension/build.ts")}`;
  await $`bun build --compile --minify-syntax --sourcemap=inline --target=${bunTarget} --define MULTIBOTS_RUNTIME_VERSION=${JSON.stringify(version)} --define MULTIBOTS_RUNTIME_RELEASE=${process.env.MULTIBOTS_RUNTIME_RELEASE === "1" ? "true" : "false"} --outfile ${join(release, executable)} ${join(root, "src/runtime/main.ts")}`;
  // The source map is inside the executable; Bun writes a copy beside it
  // all the same, which the release has no use for.
  for (const name of await readdir(release))
    if (name.endsWith(".map")) await rm(join(release, name));
  await cp(join(root, "out/extension"), join(release, "extension"), {
    recursive: true,
  });
  if (await fetchClient())
    await cp(client, join(release, "multidesktop"), { recursive: true });
  if (target.endsWith("apple-darwin")) await messagesApp();
  // An Intel build runs on Apple silicon only through Rosetta.
  if (
    target !== hostTarget &&
    (await $`arch -x86_64 /usr/bin/true`.nothrow().quiet()).exitCode !== 0
  ) {
    console.log(`Not checked: ${target} can't run here without Rosetta.`);
    return;
  }
  const reported = (
    await $`${join(release, executable)} --version`.text()
  ).trim();
  if (reported !== `multibots ${version}`)
    throw new Error(`The runtime built reports ${reported}.`);
};

// A ustar archive of `dir`'s plain files and folders, as `unpackRelease`
// reads it: a pax record names any path longer than the header holds, and
// a file keeps only whether it runs.
const archiveOf = async (dir: string) => {
  const blocks: Buffer[] = [];
  const header = (
    path: string,
    type: "0" | "5" | "x",
    mode: number,
    size: number,
  ) => {
    const block = Buffer.alloc(512);
    const put = (value: string, at: number, length: number) =>
      block.write(value.slice(0, length), at, length, "utf8");
    const octal = (value: number, at: number, length: number) =>
      put(value.toString(8).padStart(length - 1, "0"), at, length - 1);
    put(path, 0, 100);
    octal(mode, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(size, 124, 12);
    octal(0, 136, 12);
    block.fill(" ", 148, 156);
    put(type, 156, 1);
    put("ustar\0", 257, 6);
    put("00", 263, 2);
    let sum = 0;
    for (const byte of block) sum += byte;
    put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
    blocks.push(block);
  };
  const body = (data: Buffer) => {
    blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
  };
  const entry = (path: string, type: "0" | "5", mode: number, data: Buffer) => {
    if (Buffer.byteLength(path) > 100) {
      // `<length> path=<path>\n`, where the length counts itself.
      const record = ` path=${path}\n`;
      let length = Buffer.byteLength(record);
      length += String(length + String(length).length).length;
      const pax = Buffer.from(`${length}${record}`);
      header("PaxHeader", "x", 0o644, pax.length);
      body(pax);
    }
    header(path, type, mode, data.length);
    body(data);
  };
  const names = (await readdir(dir, { recursive: true })).sort();
  for (const name of names) {
    const path = name.split(sep).join("/");
    const found = await lstat(join(dir, name));
    if (found.isDirectory()) entry(`${path}/`, "5", 0o755, Buffer.alloc(0));
    else if (found.isFile())
      entry(
        path,
        "0",
        path === executable || found.mode & 0o111 ? 0o755 : 0o644,
        await readFile(join(dir, name)),
      );
    else throw new Error(`${path} in the release is not a file or a folder.`);
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
};

const pack = async () => {
  const name = `${product}-${version}-${target}.tar.gz`;
  const archive = join(out, name);
  await writeFile(archive, await archiveOf(release));
  const sha256 = createHash("sha256")
    .update(await readFile(archive))
    .digest("hex");
  await writeFile(`${archive}.sha256`, `${sha256}  ${name}\n`);
  console.log(archive);
};

const step = process.argv[2];
if (step === "build") await build();
// Not for a runtime that runs a Multidesktop build of one's own.
else if (step === "multidesktop") {
  if (!process.env.MULTIBOTS_MULTIDESKTOP) await fetchClient();
} else if (step === "pack") await pack();
else throw new Error("Usage: bun scripts/runtime.ts build|multidesktop|pack");
