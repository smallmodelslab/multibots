// CrossyTop emits one Swift file containing every "using" source. Keep
// one copy of each native file and put it back at its original position
// when building. A public checkout needs only Bun and Xcode.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const read = (name: string) => readFileSync(name, "utf8");
const input = "Multibots.cui";
const source = read(input);
const version =
  "// Multibots.cui SHA256 " +
  createHash("sha256").update(source).digest("hex") +
  "\n";
const output = "Generated.swift";
const native = new Set(
  Array.from(
    source.matchAll(/(?:appkit|macos using) "([\w-]+\.swift)"/g),
    (match) => match[1]!,
  ),
);
const marker = (file: string) => "// Include " + file;

function generate() {
  const dir = mkdtempSync(join(tmpdir(), "multibots-crossytop-"));
  try {
    execFileSync(
      process.env.CROSSY || "crossy",
      ["emit", input, "--target", "macos", "-o", dir],
      { stdio: "inherit" },
    );
    let app = read(join(dir, "App.swift"));
    for (const file of native) {
      const parts = app.split(read(file).trim());
      if (parts.length !== 2)
        throw new Error(
          "Expected one copy of " + file + " in the CrossyTop export.",
        );
      app = parts.join(marker(file));
    }
    writeFileSync(
      output,
      version + read(join(dir, "Model.swift")) + "\n" + app,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[2] === "generate") generate();
else {
  const project = read(output);
  if (!project.startsWith(version))
    throw new Error(
      "Multibots.cui changed. Regenerate the Mac project with bun crossytop/project.ts generate.",
    );
  const code = project.replace(
    /^\/\/ Include ([\w-]+\.swift)$/gm,
    (_, file: string) => {
      if (!native.delete(file))
        throw new Error("Unexpected native component " + file);
      return read(file).trim();
    },
  );
  if (native.size)
    throw new Error("Missing native components: " + [...native].join(", "));
  process.stdout.write(code);
}
