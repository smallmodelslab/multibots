import { $ } from "bun";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { executable, product, target } from "@wrkrsh/multibots-runtime/install";

// The runtime's release for this computer's platform, as the release
// workflow makes it: `build` compiles `multibots` with Bun into
// dist-runtime/release, with the Chrome extension beside it, for the
// workflow to sign; `pack` archives that folder as the release's
// `multibots-runtime-<version>-<target>.tar.gz` beside its checksum.
// MULTIBOTS_VERSION stamps the version (0.0.0 without), and
// MULTIBOTS_RUNTIME_RELEASE=1 marks a signed release build, which reports
// to analytics and installs only signed releases.

const root = join(import.meta.dir, "..");
const out = join(root, "dist-runtime");
const release = join(out, "release");
const version = process.env.MULTIBOTS_VERSION || "0.0.0";
const bunTarget = {
  "aarch64-apple-darwin": "bun-darwin-arm64",
  "x86_64-pc-windows-msvc": "bun-windows-x64",
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
}[target];

const build = async () => {
  await rm(out, { force: true, recursive: true });
  await mkdir(release, { recursive: true });
  await $`bun ${join(root, "src/extension/build.ts")}`;
  await $`bun build --compile --minify-syntax --sourcemap=inline --target=${bunTarget} --define MULTIBOTS_RUNTIME_VERSION=${JSON.stringify(version)} --define MULTIBOTS_RUNTIME_RELEASE=${process.env.MULTIBOTS_RUNTIME_RELEASE === "1" ? "true" : "false"} --outfile ${join(release, executable)} ${join(root, "src/runtime/main.ts")}`;
  await cp(join(root, "out/extension"), join(release, "extension"), {
    recursive: true,
  });
  const reported = (
    await $`${join(release, executable)} --version`.text()
  ).trim();
  if (reported !== `multibots ${version}`)
    throw new Error(`The runtime built reports ${reported}.`);
};

const pack = async () => {
  const name = `${product}-${version}-${target}.tar.gz`;
  const archive = join(out, name);
  await $`tar -czf ${archive} -C ${release} .`;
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
