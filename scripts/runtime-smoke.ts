import { $ } from "bun";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// The runtime's release, run as a user's computer runs it: two releases of
// this commit built and archived, the first installed from a folder whose
// path has a space, `run` keeping `serve` going (killed, it comes back), a
// GUI's connection, a second `run` joining the first, a sealed credential
// kept across a restart, the Multidesktop client the release carries
// running from it, and an update to the second from a local catalog.
// The login service (`up`) is left out: Windows starts it at logon only,
// so there the smoke runs the logon task's command line itself.

const root = join(import.meta.dir, "..");
const work = await mkdtemp(join(tmpdir(), "multibots smoke "));
const [first, second] = ["0.0.1", "0.0.2"];
const secret = `smoke-${crypto.randomUUID()}`;

// Each release, built as the workflow builds one, then archived.
const archives: Record<string, string> = {};
for (const version of [first, second]) {
  const out = join(work, `build ${version}`);
  const env = {
    ...process.env,
    MULTIBOTS_RUNTIME_OUT: out,
    MULTIBOTS_RUNTIME_RELEASE: "",
    MULTIBOTS_VERSION: version,
  };
  await $`bun ${join(root, "scripts/runtime.ts")} build`.env(env).quiet();
  archives[version] = (
    await $`bun ${join(root, "scripts/runtime.ts")} pack`.env(env).text()
  ).trim();
}

// The catalog the update comes from, and a model server the credential is
// kept for, on a free port: two runs may share a computer.
const served = new Map<string, Buffer>();
const catalog = Bun.serve({
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/multibots-runtime/channels/")) {
      const bytes = served.get("archive");
      const name = served.get("name")?.toString();
      return bytes && name
        ? Response.json({
            assets: [
              {
                name,
                sha256: createHash("sha256").update(bytes).digest("hex"),
                size: bytes.length,
                url: new URL(`/files/${name}`, request.url).href,
              },
            ],
            version: second,
          })
        : new Response("none", { status: 404 });
    }
    if (path.startsWith("/files/")) return new Response(served.get("archive"));
    if (path === "/v1/models")
      return Response.json({ data: [{ id: "smoke", object: "model" }] });
    return new Response("none", { status: 404 });
  },
  hostname: "127.0.0.1",
  port: 0,
});

// The runtime's data, its install and its catalog are this run's own.
Object.assign(process.env, {
  MULTIBOTS_DOWNLOADS: catalog.url.origin,
  MULTIBOTS_HOME: join(work, "data folder"),
  MULTIBOTS_INSTALL: join(work, "install folder"),
  MULTIBOTS_PORT: "47382",
  MULTIBOTS_RELAY: "http://127.0.0.1:9",
});
// Imported once the environment names them.
const { Connection, dataFolder } =
  await import("@wrkrsh/multibots-runtime/connect");
const { commandTarget, unpackRelease } =
  await import("@wrkrsh/multibots-runtime/install");

const step = (text: string) => console.log(`\n== ${text}`);
const fail = (text: string): never => {
  throw new Error(text);
};
const until = async <T>(what: string, check: () => Promise<T | null>) => {
  const end = Date.now() + 90_000;
  for (;;) {
    const found = await check().catch(() => null);
    if (found) return found;
    if (Date.now() > end) fail(`Timed out waiting for ${what}.`);
    await delay(500);
  }
};
const connect = () =>
  until("the runtime to answer", () =>
    Connection.open(dataFolder(), "runtime smoke", 2000),
  );

const runs: ChildProcess[] = [];
// `run`, as the login service starts it, with what it says shown.
const run = async () => {
  const file =
    (await commandTarget()) ?? fail("The command leads to no release.");
  const child = spawn(file, ["run"], { stdio: "pipe", windowsHide: true });
  let said = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk: Buffer) => {
      said += chunk;
      process.stdout.write(`  [run ${child.pid}] ${chunk}`);
    });
  const exited = new Promise<number | null>((done) => child.once("exit", done));
  runs.push(child);
  return { child, exited, said: () => said };
};

// The processes `run` started: `serve`, not the console Windows gives it.
const children = async (pid: number) =>
  process.platform === "win32"
    ? (
        await $`powershell.exe -NoProfile -Command ${`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid} AND Name='multibots.exe'").ProcessId`}`.text()
      )
        .split(/\s+/)
        .filter(Boolean)
        .map(Number)
    : (await $`pgrep -P ${pid}`.nothrow().text())
        .split(/\s+/)
        .filter(Boolean)
        .map(Number);

const sealedOnDisk = async () => {
  const saved = await readFile(join(dataFolder(), "own-models.json"));
  if (saved.includes(secret))
    // Only Linux without a Secret Service keeps it in a file only the user
    // reads.
    if (process.platform !== "linux")
      fail("own-models.json holds the key in plain text.");
    else console.log("  kept unsealed: this Linux has no Secret Service");
  else console.log("  own-models.json is sealed");
};

try {
  step(`Install ${first} from a folder whose path has a space`);
  const downloaded = join(
    work,
    "my downloads",
    archives[first]!.split(/[\\/]/).pop()!,
  );
  await mkdir(join(work, "my downloads"));
  await cp(archives[first]!, downloaded);
  const unpacked = join(work, "unpacked");
  await unpackRelease(downloaded, unpacked, first!);
  const executable =
    process.platform === "win32" ? "multibots.exe" : "multibots";
  console.log(
    (
      await $`${join(unpacked, executable)} install ${downloaded}`.text()
    ).trim(),
  );

  if (process.platform === "win32") {
    // Exactly as the logon task starts it, which a runner can't log on to:
    // the paths have spaces, and the variables come from the file `up`
    // keeps, not from the environment.
    step("The logon task's command line starts the runtime and logs it");
    const { keepServiceEnvironment, logFolder, windowsAction } =
      await import("../src/runtime/service");
    await keepServiceEnvironment();
    const action = windowsAction();
    console.log(`  ${action.command} ${action.arguments}`);
    const task = spawn(action.command, [action.arguments], {
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !name.startsWith("MULTIBOTS_"),
        ),
      ),
      // The task scheduler gives conhost no stdin. "ignore" would give it
      // NUL, at whose end a newer Windows' conhost closes the console, and
      // the command with it; a pipe stays open.
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    runs.push(task);
    const ended = new Promise((done) => task.once("exit", done));
    const started = await connect();
    if (started.runtime.version !== first)
      fail(`The task started ${started.runtime.version}, not ${first}.`);
    // Its `run` keeps `serve` going, rather than serving itself, as one
    // that doesn't find its install would.
    const serving =
      await $`powershell.exe -NoProfile -Command ${`(Get-CimInstance Win32_Process -Filter "Name='multibots.exe'" | Where-Object { $_.CommandLine -like '* serve' -and $_.ExecutablePath -like '${process.env.MULTIBOTS_INSTALL}\*' }).ProcessId`}`.text();
    if (!serving.trim())
      fail("The task's run serves the runtime itself, with no serve to keep.");
    // It says so once `serve` is up, which may be just after it answers.
    const log = join(logFolder(), "runtime.log");
    await until("the task's log to say it ran", async () =>
      (await readFile(log, "utf8")).includes(
        `Multibots' runtime ${first} is running.`,
      ),
    );
    await started.call("quit").catch(() => {});
    started.close();
    if ((await Promise.race([ended, delay(60_000, "timeout")])) !== 0)
      fail("The task's run didn't end once the runtime quit.");
    console.log(`  started ${first}, and logged it`);
  }

  step("run starts serve, and a GUI connects");
  const supervisor = await run();
  let connection = await connect();
  if (connection.runtime.version !== first)
    fail(`Connected to ${connection.runtime.version}, not ${first}.`);
  console.log(`  connected to ${connection.runtime.version}`);

  step("A sealed credential is kept");
  await connection.call(
    "connectModel",
    "bots",
    {
      address: `${catalog.url.origin}/v1`,
      key: secret,
      model: "smoke",
      window: "",
    },
    "smoke",
  );
  await sealedOnDisk();
  connection.close();

  step("A second run joins the first");
  const joining = await run();
  const code = await Promise.race([joining.exited, delay(60_000, "timeout")]);
  if (code !== 0) fail(`The second run ended with ${code}.`);
  if (!/already running/.test(joining.said()))
    fail("The second run didn't say the runtime already runs.");

  step("serve, killed, comes back");
  const [served1] = await until("serve to start", async () => {
    const found = await children(supervisor.child.pid!);
    return found.length ? found : null;
  });
  // As it crashes: SIGTERM is how serve is asked to quit.
  process.kill(served1!, "SIGKILL");
  await until("serve to end", async () =>
    (await children(supervisor.child.pid!)).includes(served1!) ? null : true,
  );
  connection = await connect();
  const [served2] = await children(supervisor.child.pid!);
  if (!served2 || served2 === served1) fail("serve didn't start again.");
  if (!/starting it again/.test(supervisor.said()))
    fail("run didn't say it started serve again.");
  console.log(`  serve ${served1} killed, ${served2} serves`);

  step("The credential is there after the restart");
  const state = (await connection.call("state")) as {
    ownModels: { bots: ({ model: string } | string)[] };
  };
  if (
    !state.ownModels.bots.some(
      (model) => typeof model === "object" && model.model === "smoke",
    )
  )
    fail("The model connected before the restart is gone.");
  await sealedOnDisk();

  // Where the platform has one: an Intel Mac's release carries none.
  if (existsSync(join(work, `build ${first}`, "release", "multidesktop"))) {
    step("The Multidesktop client the release carries runs");
    const client = await until("the client's version", async () => {
      const { multidesktop } = (await connection.call("state")) as {
        multidesktop: { version: string | null };
      };
      return multidesktop.version;
    });
    console.log(`  Multidesktop ${client}`);
    // Its desktop answers for the screen on Windows. Not on a Mac or Linux:
    // its socket's path, under this folder in the system's temporary one, is
    // longer than a Unix socket's may be, and Linux needs a display.
    if (process.platform === "win32")
      await until("the desktop to answer", async () => {
        const { hosts } = (await connection.call("state")) as {
          hosts: { screen: string | null }[];
        };
        return hosts[0]?.screen;
      });
  }

  step(`Update to ${second} from the catalog`);
  served.set("archive", await readFile(archives[second]!));
  served.set("name", Buffer.from(archives[second]!.split(/[\\/]/).pop()!));
  const updated = (await connection.call("update")) as { latest: string };
  if (updated.latest !== second) fail(`The update found ${updated.latest}.`);
  connection.close();
  connection = await until("the update to run", async () => {
    const next = await Connection.open(dataFolder(), "runtime smoke", 2000);
    if (next.runtime.version === second) return next;
    next.close();
    return null;
  });
  console.log(`  ${second} runs`);
  const after = (await connection.call("state")) as typeof state;
  if (!after.ownModels.bots.some((model) => typeof model === "object"))
    fail("The model is gone after the update.");

  step("Quit");
  await connection.call("quit").catch(() => {});
  connection.close();
  const ended = await Promise.race([
    supervisor.exited,
    delay(60_000, "timeout"),
  ]);
  if (ended !== 0) fail(`run ended with ${ended}.`);
  console.log("\nThe runtime smoke passed.");
} catch (error) {
  // What the runtime wrote, and the newest release's `serve` run in view.
  console.log("\n== What the runtime left");
  for (const file of [
    join(dataFolder(), "logs", "runtime.jsonl"),
    join(dataFolder(), "logs", "runtime.log"),
    join(dataFolder(), "runtime-failed.json"),
    join(process.env.MULTIBOTS_INSTALL!, "healthy"),
  ])
    console.log(
      `-- ${file}\n${(await readFile(file, "utf8").catch(() => "(none)")).slice(-6000)}`,
    );
  const versions = join(process.env.MULTIBOTS_INSTALL!, "versions");
  console.log(
    `-- versions: ${(await readdir(versions).catch(() => [])).join(", ")}`,
  );
  const newest = await commandTarget();
  // What the desktop of the client it carries says of itself.
  const client =
    newest &&
    join(
      dirname(newest),
      "multidesktop",
      process.platform === "win32" ? "multidesktop.exe" : "multidesktop",
    );
  if (client && existsSync(client)) {
    const config = join(dataFolder(), "multidesktop.toml");
    const said = await $`${client} --config ${config} status --json`
      .nothrow()
      .quiet();
    console.log(`-- multidesktop status\n${said.stdout}${said.stderr}`);
  }
  for (const child of runs) if (child.exitCode === null) child.kill();
  if (newest) {
    console.log(`-- ${newest} serve, alone`);
    const alone = spawn(newest, ["serve"], {
      stdio: "inherit",
      windowsHide: true,
    });
    const code = await Promise.race([
      new Promise((done) => alone.once("exit", done)),
      delay(20_000, "still running after 20 s"),
    ]);
    console.log(`-- it ended: ${code}`);
    if (alone.exitCode === null) alone.kill();
  }
  throw error;
} finally {
  for (const child of runs) if (child.exitCode === null) child.kill();
  await catalog.stop(true);
  // The key macOS kept for this data folder.
  if (process.platform === "darwin")
    await $`security delete-generic-password -s Multibots -a ${createHash("sha256").update(dataFolder()).digest("hex")}`
      .quiet()
      .nothrow();
  await delay(1000);
  await rm(work, { force: true, recursive: true }).catch(() => {});
}
