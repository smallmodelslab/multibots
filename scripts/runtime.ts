import { $ } from "bun";
import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, sep } from "node:path";
import { gzipSync } from "node:zlib";

import {
  executable,
  product,
  releaseTarget,
  target as hostTarget,
} from "@wrkrsh/multibots-runtime/install";

// The runtime's release for this computer's platform, as the release
// workflow makes it: `build` compiles `multibots` with Bun into
// dist-runtime/release, with the Chrome extension beside it, and on a Mac
// the app its bots read and send texts through, for the workflow to sign;
// `pack` archives that folder as the release's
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
else if (step === "pack") await pack();
else throw new Error("Usage: bun scripts/runtime.ts build|pack");
