import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { dataFolder } from "@wrkrsh/multibots-runtime/connect";
import { command } from "@wrkrsh/multibots-runtime/install";

// The runtime starts at login and keeps running with every window closed:
// a LaunchAgent on macOS, a systemd user unit on Linux and a logon task on
// Windows, each running `multibots run` through the command on the PATH, so
// it starts the current release. `MULTIBOTS_SERVICE` names another, so a
// runtime tried out leaves the user's alone.

const exec = promisify(execFile);
const run = async (file: string, args: string[]) => {
  try {
    await exec(file, args, { windowsHide: true });
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    throw new Error(
      `${file} ${args.join(" ")} failed: ${stderr?.trim() || (error as Error).message}`,
    );
  }
};
const succeeds = (file: string, args: string[]) =>
  exec(file, args, { windowsHide: true }).then(
    () => true,
    () => false,
  );

export const serviceName = () =>
  process.env.MULTIBOTS_SERVICE ||
  (process.platform === "darwin"
    ? "com.multibots.runtime"
    : process.platform === "win32"
      ? "Multibots"
      : "multibots-runtime");

// The runtime's output, where the service writes it: the journal on
// Linux, a file in the data folder elsewhere (`run --service` writes it on
// Windows).
export const logFolder = () => join(dataFolder(), "logs");
export const serviceLog = () =>
  process.platform === "linux"
    ? `journalctl --user -u ${serviceName()}`
    : join(logFolder(), "runtime.log");

// What the service runs with besides what its system gives: the folders,
// ports and services a runtime tried out uses, and the PATH of whoever set
// it up, whose commands the bots' shells then find.
const carried = [
  "MULTIBOTS_DOWNLOADS",
  "MULTIBOTS_HOME",
  "MULTIBOTS_INSTALL",
  "MULTIBOTS_MESSAGES",
  "MULTIBOTS_MULTIDESKTOP",
  "MULTIBOTS_PORT",
  "MULTIBOTS_RELAY",
  "MULTIBOTS_SERVICE",
  "PATH",
];
const environment = () =>
  carried.flatMap((name) => {
    const value = process.env[name];
    return value ? [[name, value] as const] : [];
  });

// Written only when it changed; whether it did.
const write = async (path: string, text: string) => {
  if ((await readFile(path, "utf8").catch(() => null)) === text) return false;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return true;
};

const xml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const mac = {
  plist: () =>
    join(homedir(), "Library/LaunchAgents", `${serviceName()}.plist`),
  target: () => `gui/${process.getuid?.() ?? 0}/${serviceName()}`,
  async up() {
    const log = xml(join(logFolder(), "runtime.log"));
    await mkdir(logFolder(), { recursive: true });
    const variables = environment()
      .map(
        ([name, value]) =>
          `\n\t\t<key>${name}</key>\n\t\t<string>${xml(value)}</string>`,
      )
      .join("");
    // Started again only when it fails, as when it moves to a new release;
    // one that finds another already running ends.
    const changed = await write(
      mac.plist(),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${xml(serviceName())}</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>${xml(command())}</string>
\t\t<string>run</string>
\t</array>
\t<key>EnvironmentVariables</key>
\t<dict>${variables}
\t</dict>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<dict>
\t\t<key>SuccessfulExit</key>
\t\t<false/>
\t</dict>
\t<key>ProcessType</key>
\t<string>Interactive</string>
\t<key>StandardOutPath</key>
\t<string>${log}</string>
\t<key>StandardErrorPath</key>
\t<string>${log}</string>
</dict>
</plist>
`,
    );
    const loaded = () => succeeds("launchctl", ["print", mac.target()]);
    if (changed && (await loaded())) await mac.down(false);
    if (!(await loaded()))
      await run("launchctl", [
        "bootstrap",
        `gui/${process.getuid?.() ?? 0}`,
        mac.plist(),
      ]);
    else await run("launchctl", ["kickstart", mac.target()]);
  },
  async down(remove = true) {
    if (await succeeds("launchctl", ["print", mac.target()])) {
      await run("launchctl", ["bootout", mac.target()]);
      for (let tries = 0; tries < 50; tries++) {
        if (!(await succeeds("launchctl", ["print", mac.target()]))) break;
        await delay(100);
      }
    }
    if (remove) await rm(mac.plist(), { force: true });
  },
};

const linux = {
  unit: () =>
    join(
      process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
      "systemd/user",
      `${serviceName()}.service`,
    ),
  async up() {
    const quote = (text: string) => {
      if (/[\n\r]/.test(text))
        throw new Error(`${JSON.stringify(text)} can't go in a systemd unit.`);
      return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;
    };
    await write(
      linux.unit(),
      `[Unit]
Description=Multibots runtime

[Service]
ExecStart=${quote(command())} run
${environment()
  .map(([name, value]) => `Environment=${quote(`${name}=${value}`)}\n`)
  .join("")}Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`,
    );
    await run("systemctl", ["--user", "daemon-reload"]);
    await run("systemctl", ["--user", "enable", serviceName()]);
    await run("systemctl", ["--user", "start", serviceName()]);
  },
  async down() {
    if (existsSync(linux.unit()))
      await run("systemctl", ["--user", "disable", "--now", serviceName()]);
    await rm(linux.unit(), { force: true });
    await run("systemctl", ["--user", "daemon-reload"]).catch(() => {});
  },
};

// What the logon task's `run` is given: a task carries no environment, so
// `up` keeps the variables the other services carry in this file, which
// `run --service` reads first (`service-environment.ts`).
export const serviceFile = () => join(dataFolder(), "service.json");
export const keepServiceEnvironment = () =>
  write(
    serviceFile(),
    `${JSON.stringify(Object.fromEntries(environment()), null, 2)}\n`,
  );

// The task's action: `run` through the command, in a console no one sees.
// conhost starts the command `.cmd` directly, which Windows runs as
// `cmd /c ""<command>" run --service "<file>""`, keeping both paths whole
// with spaces and parentheses in them; a `cmd.exe /c ""…""` of our own
// didn't survive conhost with a space in the path. The CI smoke runs it.
export const windowsAction = () => ({
  command: "conhost.exe",
  arguments: `--headless "${command()}" run --service "${serviceFile()}"`,
});

const windows = {
  async up() {
    // The account's own SID: the name the environment gives
    // (`USERDOMAIN\USERNAME`) needn't map to an account, as over SSH.
    const { stdout } = await exec("whoami", ["/user", "/fo", "csv", "/nh"], {
      windowsHide: true,
    });
    const user = stdout.trim().split(",").pop()?.replaceAll('"', "");
    if (!user?.startsWith("S-"))
      throw new Error(`whoami gave no account: ${stdout.trim()}`);
    await keepServiceEnvironment();
    const action = windowsAction();
    // Started at logon, and checked every minute, which starts it again
    // when `run` itself ended; while it runs, the check does nothing.
    const task = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>${xml(user)}</UserId></LogonTrigger>
    <TimeTrigger><Enabled>true</Enabled><StartBoundary>2000-01-01T00:00:00</StartBoundary><Repetition><Interval>PT1M</Interval></Repetition></TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author"><UserId>${xml(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>${xml(action.command)}</Command><Arguments>${xml(action.arguments)}</Arguments></Exec>
  </Actions>
</Task>
`;
    const file = join(logFolder(), "task.xml");
    await mkdir(logFolder(), { recursive: true });
    await writeFile(
      file,
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(task, "utf16le")]),
    );
    await run("schtasks", [
      "/Create",
      "/F",
      "/TN",
      serviceName(),
      "/XML",
      file,
    ]);
    await rm(file, { force: true });
    await run("schtasks", ["/Run", "/TN", serviceName()]);
  },
  async down() {
    if (await succeeds("schtasks", ["/Query", "/TN", serviceName()])) {
      await run("schtasks", ["/End", "/TN", serviceName()]).catch(() => {});
      await run("schtasks", ["/Delete", "/F", "/TN", serviceName()]);
    }
    await rm(serviceFile(), { force: true });
  },
};

const system =
  process.platform === "darwin"
    ? mac
    : process.platform === "win32"
      ? windows
      : linux;

// Registers the runtime to start at login and starts it.
export const up = async () => {
  if (!existsSync(command()))
    throw new Error(
      `Multibots' runtime isn't installed at ${command()}. Install it first.`,
    );
  await system.up();
};

// Stops the runtime and no longer starts it at login.
export const down = () => system.down();
