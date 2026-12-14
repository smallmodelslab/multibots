import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

import type { Card } from "@wrkrsh/multibots-runtime";
import { Browser } from "../runtime/browser";
import { vault } from "../runtime/features/vault";
import {
  bot as newBot,
  folder as botsFolder,
  rested,
  server,
  started,
  type Said,
} from "../runtime/rig";
import { browserProtocol } from "../shared/browser";
import type { FormCard, VaultCommands } from "../shared/features/vault";
import { botTools, localShell } from "../runtime/tools";
import { feedItems, members, serveFixtures } from "./fixtures";

// A bot's browser tool against a real Chrome, with the built extension
// loaded and the native messaging host set up as Multibots sets it up, in a
// profile of its own. Run `bun run build` first. CHROME names the browser
// when it is not Google Chrome where it usually is.

const built = fileURLToPath(new URL("../../out/extension", import.meta.url));
// Chrome runs the runtime from source as the extension's host.
const runtime = [
  process.execPath,
  fileURLToPath(new URL("../runtime/main.ts", import.meta.url)),
];
const chromePath =
  process.env.CHROME ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "google-chrome");

let scratch: string;
let chrome: ChildProcess;
let browser: Browser;
let fixtures: Awaited<ReturnType<typeof serveFixtures>>;
let folder: string;

// Chrome's own protocol over its pipe, the only way to load an unpacked
// extension into it.
let next = 0;
const waiting = new Map<
  number,
  { done(value: unknown): void; fail(error: Error): void }
>();
const listen = () => {
  let buffer = "";
  chrome.stdio[4]!.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    for (let end = buffer.indexOf("\0"); end >= 0; end = buffer.indexOf("\0")) {
      const message = JSON.parse(buffer.slice(0, end)) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
      };
      buffer = buffer.slice(end + 1);
      const waiter = waiting.get(message.id ?? 0);
      waiting.delete(message.id ?? 0);
      if (message.error) waiter?.fail(new Error(message.error.message));
      else waiter?.done(message.result);
    }
  });
  chrome.once("exit", () => {
    for (const waiter of waiting.values())
      waiter.fail(new Error("Chrome exited."));
  });
};
const cdp = <T>(method: string, params: object = {}, sessionId?: string) =>
  new Promise<T>((done, fail) => {
    const id = ++next;
    waiting.set(id, { done: (value) => done(value as T), fail });
    setTimeout(
      () => fail(new Error(`${method} got no answer.`)),
      30_000,
    ).unref();
    (chrome.stdio[3] as Writable).write(
      `${JSON.stringify({ id, method, params, sessionId })}\0`,
    );
  });

// Allows the extension on the page it opens when installed, as a person
// would.
const allow = async () => {
  for (let waited = 0; ; waited += 100) {
    const { targetInfos } = await cdp<{
      targetInfos: { targetId: string; type: string; url: string }[];
    }>("Target.getTargets");
    const page = targetInfos.find(
      ({ type, url }) => type === "page" && url.endsWith("/popup.html"),
    );
    if (page) {
      const { sessionId } = await cdp<{ sessionId: string }>(
        "Target.attachToTarget",
        { flatten: true, targetId: page.targetId },
      );
      const clicked = await cdp<{ result: { value: boolean } }>(
        "Runtime.evaluate",
        {
          expression: `(() => { const allow = document.querySelector("#allow"); if (!allow || allow.closest("[hidden]")) return false; allow.click(); return true; })()`,
          returnByValue: true,
        },
        sessionId,
      );
      if (clicked.result.value) return;
    }
    if (waited > 20_000)
      throw new Error("The extension did not ask to be allowed.");
    await sleep(100);
  }
};

before(async () => {
  if (!existsSync(join(built, "manifest.json")))
    throw new Error("Run `bun run build` first.");
  scratch = await mkdtemp(join(tmpdir(), "multibots-chrome-"));
  folder = join(scratch, "files");
  const profile = join(scratch, "profile");
  fixtures = await serveFixtures();
  // Chrome looks for the user's native messaging hosts in its profile.
  browser = new Browser(join(scratch, "home"), built, runtime, () => {}, [
    join(profile, "NativeMessagingHosts"),
  ]);
  const extension = await browser.setUp();
  await browser.start();
  chrome = spawn(
    chromePath,
    [
      "--remote-debugging-pipe",
      "--enable-unsafe-extension-debugging",
      `--user-data-dir=${profile}`,
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1200,900",
      // CI's Linux may not let Chromium sandbox itself, as Playwright's
      // runs assume too; the pages are the test's own.
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  listen();
  await cdp("Extensions.loadUnpacked", { path: extension });
  // Nothing connects before it is allowed.
  await sleep(1000);
  assert.equal(browser.state().connected, false);
  await allow();
  for (let waited = 0; !browser.state().connected; waited += 100) {
    if (waited > 20_000) throw new Error("The extension did not connect.");
    await sleep(100);
  }
});

after(async () => {
  // Its profile is removed once it has exited.
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, "exit");
    chrome.kill();
    await exited;
  }
  fixtures?.stop();
  await browser?.close();
  await rm(scratch, { force: true, recursive: true });
});

const toolsOf = (bot: string) =>
  botTools({
    browser: { bot, name: `Bot ${bot}`, onUse: () => {}, send: browser.send },
    folder,
    shell: localShell(() => {
      throw new Error("No other computers here.");
    }),
    here: "this computer",
    messages: null,
    onCommand: () => {},
    onRecap: async () => {},
    others: [],
    reads: false,
    repls: () => {
      throw new Error("No screen here.");
    },
    screen: false,
    whiteboard: {
      edit: async () => ({ added: [], text: "" }),
      view: async () => ({ image: null, text: "" }),
    },
  });

type Input = Parameters<
  NonNullable<ReturnType<typeof toolsOf>["browser"]>["execute"]
>[0];
const use = (bot: string, input: Partial<Input>) =>
  toolsOf(bot).browser!.execute!(input as Input, {
    context: {},
    messages: [],
    toolCallId: "test",
  }) as Promise<{ text: string; images: string[] }>;

const outlineOf = (bot: string, tab: number) =>
  // oxlint-disable-next-line react/rules-of-hooks -- this file's use, not React's
  use(bot, { action: "snapshot", tab }).then(({ text }) => text);

const navigate = (bot: string, tab: number, url: string) =>
  // oxlint-disable-next-line react/rules-of-hooks -- this file's use, not React's
  use(bot, { action: "navigate", tab, url });
// The page a form was sent to, once it is there.
const arrived = async (look: () => Promise<string>) => {
  for (let tries = 0; tries < 100; tries += 1) {
    const outline = await look();
    if (/signed-in\?.*Signed in as/s.test(outline)) return outline;
    await new Promise((wait) => setTimeout(wait, 50));
  }
  throw new Error("The form was sent nowhere.");
};
const pictureOf = (bot: string, tab: number) =>
  // oxlint-disable-next-line react/rules-of-hooks -- this file's use, not React's
  use(bot, { action: "screenshot", tab }).then(({ images }) => images[0]!);

// A picture's first 600 rows. Its height changes while Chrome's bar about the
// debugger slides in, and a PNG's row depends on those above it alone.
const top = (png: string) => {
  const bytes = Buffer.from(png, "base64");
  const parts: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12)
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const rows = inflateSync(Buffer.concat(parts));
  const width = rows.length / bytes.readUInt32BE(20);
  return rows.subarray(0, 600 * width).toString("base64");
};

const tabOf = (text: string) => Number(/^Tab (\d+)/.exec(text)![1]);
// The ref of the outline's line that has the text.
const refOf = (outline: string, text: string) => {
  const line = outline.split("\n").find((each) => each.includes(text));
  if (!line) throw new Error(`No "${text}" in:\n${outline}`);
  return Number(/\[(\d+)\]/.exec(line)![1]);
};

test("a bot reads a form, fills it in and sees what it did", async () => {
  const opened = await use("a", {
    action: "open",
    url: `${fixtures.url}form`,
  });
  assert.match(opened.text, /Greeter/);
  const tab = tabOf(opened.text);
  const { text: outline } = await use("a", { action: "snapshot", tab });
  assert.match(outline, /textbox "Name" = "someone"/);
  await use("a", {
    action: "type",
    ref: refOf(outline, 'textbox "Name"'),
    tab,
    text: "Ada",
  });
  await use("a", {
    action: "click",
    ref: refOf(outline, 'button "Greet"'),
    tab,
  });
  const done = await use("a", { action: "snapshot", tab });
  assert.match(done.text, /text "Hello, Ada!"/);
  // What an iframe holds is in the snapshot, and acts by its refs too.
  await use("a", {
    action: "click",
    ref: refOf(done.text, 'button "Inside"'),
    tab,
  });
  assert.match(
    (await use("a", { action: "snapshot", tab })).text,
    /text "Clicked inside"/,
  );
  const shot = await use("a", { action: "screenshot", tab });
  assert.equal(shot.images.length, 1);
  assert.equal(
    Buffer.from(shot.images[0]!, "base64").subarray(1, 4).toString(),
    "PNG",
  );
  assert.match(
    (await use("a", { action: "tabs" })).text,
    new RegExp(`Tab ${tab}:`),
  );
  // Another bot's tabs are out of reach, as are the user's.
  await assert.rejects(
    use("b", { action: "snapshot", tab }),
    /is not one of yours/,
  );
  assert.equal(
    (await use("b", { action: "tabs" })).text,
    "You have no tabs open.",
  );
  await use("a", { action: "close", tab });
  assert.equal(
    (await use("a", { action: "tabs" })).text,
    "You have no tabs open.",
  );
});

const linesOf = (text: string) => text.split("\n");
const count = (lines: string[], line: string) =>
  lines.filter((each) => each === line).length;

test("scroll_capture reads a long virtualized list inside a dialog whole, each row once", async () => {
  const tab = tabOf(
    (await use("a", { action: "open", url: `${fixtures.url}members` })).text,
  );
  const { text: outline } = await use("a", { action: "snapshot", tab });
  const read = await use("a", {
    action: "scroll_capture",
    maxSteps: 300,
    // The dialog, whose list scrolls inside it.
    ref: refOf(outline, 'dialog "Members"'),
    tab,
  });
  assert.match(read.text, /reached the end/);
  const lines = linesOf(read.text);
  for (let index = 1; index <= members; index++) {
    const n = String(index).padStart(4, "0");
    assert.equal(count(lines, `Member ${n} @member${n}`), 1, `Member ${n}`);
  }
  // Each row's own "Follow" and "Message", though the list moves their
  // nodes from row to row; the sticky header once; and nothing from
  // behind the dialog.
  assert.equal(count(lines, "Follow"), members);
  assert.equal(count(lines, "Message"), members);
  assert.equal(count(lines, "Members"), 1);
  assert.doesNotMatch(read.text, /Behind the dialog/);
  assert.ok(read.images.length > 0);
  const saved = await readdir(join(folder, "captures"));
  assert.ok(saved.some((name) => name.endsWith(".txt")));
  assert.ok(saved.filter((name) => name.endsWith(".png")).length > 1);
});

test("what a bot stops waiting for stops in Chrome too", async () => {
  const tab = tabOf(
    (await use("a", { action: "open", url: `${fixtures.url}members` })).text,
  );
  const { text: outline } = await use("a", { action: "snapshot", tab });
  const stopped = new AbortController();
  const reading = browser.send(
    {
      action: "scroll_capture",
      bot: "a",
      maxSteps: 300,
      ref: refOf(outline, 'dialog "Members"'),
      tab,
    },
    600_000,
    stopped.signal,
  );
  await sleep(2000);
  stopped.abort();
  await assert.rejects(reading, { name: "AbortError" });
  // The tab takes one command at a time.
  const before = Date.now();
  await use("a", { action: "snapshot", tab });
  assert.ok(Date.now() - before < 5000);
});

test("scroll_capture waits for a page that loads more at its end, and what loads above moves nothing twice", async () => {
  const tab = tabOf(
    (await use("a", { action: "open", url: `${fixtures.url}feed` })).text,
  );
  const read = await use("a", { action: "scroll_capture", tab });
  assert.match(read.text, /reached the end/);
  const lines = linesOf(read.text);
  for (let index = 1; index <= feedItems; index++)
    assert.equal(count(lines, `Post number ${index}`), 1, `Post ${index}`);
  assert.equal(count(lines, "End of feed"), 1);
});

test("an extension Chrome loaded before Multibots updated it reloads into this one", async () => {
  const { socket: path, token } = JSON.parse(
    await readFile(join(scratch, "home", "browser", "connection.json"), "utf8"),
  ) as { socket: string; token: string };
  const old = connect(path);
  old.write(
    `${JSON.stringify({ token })}\n${JSON.stringify({ hello: browserProtocol - 1 })}\n`,
  );
  const [reply] = (await once(old.setEncoding("utf8"), "data")) as [string];
  old.destroy();
  assert.deepEqual(JSON.parse(reply.split("\n")[0]!), { reload: true });
});

// A vault on a server of its own, its model saying what `says` has, whose
// Chrome is this one.
const vaultServer = async (says: Said[], asked: string[]) => {
  const dir = await botsFolder();
  const one = await started(
    server({ asked, browser, dir, features: [vault], says }),
  );
  const { id: botId } = await one.bots.handle(newBot("Ada"));
  const ask = <K extends keyof VaultCommands>(
    name: K,
    input: VaultCommands[K]["input"],
  ) =>
    one.bots.handle({
      feature: "vault",
      input,
      name,
      type: "feature",
    }) as Promise<VaultCommands[K]["result"]>;
  let replies = 0;
  // Has the bot do what `says` was given, and answers what its tools said.
  const run = async (text: string, ...steps: Said[]) => {
    says.push(...steps);
    const before = asked.length;
    await one.bots.handle({ botId, text, type: "bot.send", uploads: [] });
    const detail = await rested(one, botId, (replies += 1), 60_000);
    return { detail, read: asked.slice(before).join("\n") };
  };
  const close = async () => {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  };
  return { ask, botId, close, one, run, shown: () => (replies += 1) };
};

test("a bot signs in with the vault, or a form the user fills in, and never sees what went in", async () => {
  const asked: string[] = [];
  const { ask, botId, close, one, run, shown } = await vaultServer([], asked);
  const password = "correct horse battery";
  const code = "open sesame 42";
  try {
    await ask("saveLogin", {
      hint: "Use for tests",
      password,
      username: "ada@example.com",
      website: fixtures.url,
    });
    await ask("saveLogin", {
      hint: "",
      password: "never to go there",
      username: "ada",
      website: "example.com",
    });
    const { contacts, logins } = await ask("list", null);
    assert.deepEqual(contacts, []);
    assert.doesNotMatch(JSON.stringify(logins), /correct horse/);
    const login = logins.find(
      ({ website }) => website !== "https://example.com",
    )!;
    const elsewhere = logins.find((each) => each !== login)!;

    const opened = tabOf(
      (await use(botId, { action: "open", url: `${fixtures.url}sign-in` }))
        .text,
    );
    const look = () => outlineOf(botId, opened);
    const picture = () => pictureOf(botId, opened);
    const fields = (outline: string) => [
      { kind: "username", ref: refOf(outline, 'textbox "Email"') },
      { kind: "password", ref: refOf(outline, 'textbox "Password"') },
    ];
    const outline = await look();

    // Not a login of another site.
    const refused = await run("Sign in", {
      input: {
        fields: fields(outline),
        item: elsewhere.id,
        tab: opened,
        website: fixtures.url,
      },
      tool: "fill_from_vault",
    });
    assert.match(refused.read, /That login is for example\.com/);
    assert.match(await look(), /textbox "Password"\n/);

    // Nor a password where the page would show it.
    const shows = await run("Sign in", {
      input: {
        fields: [{ ...fields(outline)[0], kind: "password" }],
        item: login.id,
        tab: opened,
        website: fixtures.url,
      },
      tool: "fill_from_vault",
    });
    assert.match(shows.read, /is no password field/);

    // Filled, and still hidden once the page shows its password field.
    const filled = await run("Sign in", {
      input: {
        fields: fields(outline),
        item: login.id,
        tab: opened,
        website: fixtures.url,
      },
      tool: "fill_from_vault",
    });
    assert.match(filled.read, /Filled\./);
    await use(botId, {
      action: "click",
      ref: refOf(outline, '"Show password"'),
      tab: opened,
    });
    assert.match(await look(), /"Email" = "ada@example\.com"/);
    assert.match(await look(), /textbox "Password" = "•••"/);
    if (process.env.VAULT_SHOTS)
      await writeFile(
        join(process.env.VAULT_SHOTS, "filled-page.png"),
        Buffer.from(await picture(), "base64"),
      );

    // Sent, it is in the page's text, title and address, but not to the bot.
    await use(botId, {
      action: "click",
      ref: refOf(outline, 'button "Sign in"'),
      tab: opened,
    });
    const after = await arrived(look);
    assert.match(after, /Signed in as ada@example\.com with •••\./);
    assert.match(after, /password=•••/);
    if (process.env.VAULT_SHOTS)
      await writeFile(
        join(process.env.VAULT_SHOTS, "echoed-page.png"),
        Buffer.from(await picture(), "base64"),
      );

    // A picture of it is one of any password as long, once it was filled.
    const said = async (password: string) => {
      const query = new URLSearchParams({ password, user: "ada" });
      await navigate(botId, opened, `${fixtures.url}signed-in?${query}`);
      return top(await picture());
    };
    const other = "another horse battery";
    const [dots, words] = [await said(password), await said(other)];
    assert.notEqual(words, dots);
    await ask("saveLogin", {
      hint: "",
      password: other,
      username: "other",
      website: fixtures.url,
    });
    await navigate(botId, opened, `${fixtures.url}sign-in`);
    const otherLogin = (await ask("list", null)).logins.find(
      ({ username }) => username === "other",
    )!;
    await run("Sign in as the other", {
      input: {
        fields: fields(await look()).slice(1),
        item: otherLogin.id,
        tab: opened,
        website: fixtures.url,
      },
      tool: "fill_from_vault",
    });
    assert.equal(await said(other), dots);

    // What isn't saved, the user types into a card.
    await navigate(botId, opened, `${fixtures.url}sign-in`);
    shown();
    const { detail } = await run("Sign in as Grace", {
      input: {
        fields: fields(await look()),
        submit: true,
        tab: opened,
        why: "To read your orders.",
      },
      tool: "ask_to_fill",
    });
    const message = detail.messages.findLast(({ cards }) => cards)!;
    const card = message.cards![0] as Card<FormCard>;
    assert.equal(card.data.where, fixtures.url.slice(0, -1));
    await one.bots.handle({
      botId,
      cardId: card.id,
      choice: "fill",
      input: { save: true, values: ["grace@example.com", code] },
      messageId: message.id,
      type: "card.decide",
    });
    const woken = await rested(one, botId, shown(), 60_000);
    const answered = woken.messages.find(({ id }) => id === message.id)!
      .cards![0] as Card<FormCard>;
    assert.deepEqual(
      [answered.state, answered.data.failure, answered.data.saved],
      ["done", null, true],
    );
    assert.match(asked.at(-1)!, /The user's answers to your form are in/);
    assert.match(await arrived(look), /with •••\./);
    const saved = (await ask("list", null)).logins.find(
      ({ username }) => username === "grace@example.com",
    );
    assert.equal(saved?.website, fixtures.url.slice(0, -1));

    // A page that moved meanwhile is left alone, and the card says so.
    await run("Sign in once more", {
      input: {
        fields: [{ kind: "code", ref: refOf(await look(), "Signed in as") }],
        tab: opened,
        why: "For the code.",
      },
      tool: "ask_to_fill",
    });
    assert.match(asked.at(-1)!, /is no field to fill/);

    // Nothing of either is in what the bot keeps or was asked.
    const kept = JSON.stringify(
      await one.bots.handle({ botId, type: "bot.get" }),
    );
    for (const secret of [
      password,
      other,
      code,
      "correct+horse",
      "correct%20horse",
    ]) {
      assert.ok(!asked.join("\n").includes(secret), secret);
      assert.ok(!kept.includes(secret), secret);
    }
    await use(botId, { action: "close", tab: opened });
  } finally {
    await close();
  }
});

test("contact info fills an address, lists included, and reads as dots", async () => {
  const asked: string[] = [];
  const { ask, botId, close, run } = await vaultServer([], asked);
  try {
    await ask("saveContact", {
      address_line_1: "12 Analytical Row",
      address_line_2: "",
      city: "",
      company: "",
      country: "Canada",
      email: "",
      first_name: "Ada",
      hint: "",
      last_name: "Lovelace",
      nickname: "Home",
      phone: "",
      postal_code: "",
      region: "",
    });
    const [home] = (await ask("list", null)).contacts;
    const tab = tabOf(
      (await use(botId, { action: "open", url: `${fixtures.url}address` }))
        .text,
    );
    const outline = (await use(botId, { action: "snapshot", tab })).text;
    const { read } = await run(
      "Fill in my address",
      { input: {}, tool: "list_vault" },
      {
        input: {
          fields: [
            { kind: "full_name", ref: refOf(outline, 'textbox "Name"') },
            { kind: "address_line_1", ref: refOf(outline, 'textbox "Street"') },
            { kind: "country", ref: refOf(outline, 'combobox "Country"') },
          ],
          item: home!.id,
          tab,
          website: fixtures.url,
        },
        tool: "fill_from_vault",
      },
    );
    assert.match(read, /Home, with first_name, last_name, address_line_1/);
    const filled = (await use(botId, { action: "snapshot", tab })).text;
    assert.equal(filled.match(/= "•••"/g)?.length, 3);
    assert.doesNotMatch(filled + asked.join("\n"), /Analytical|Lovelace/);
  } finally {
    await close();
  }
});
