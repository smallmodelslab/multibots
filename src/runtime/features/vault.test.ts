import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { guest, type UiElement } from "@wrkrsh/computer-use";
import { sharedId, type Card } from "@wrkrsh/multibots-runtime";
import {
  contactFields,
  type ContactField,
  type FormCard,
  type VaultCommands,
} from "../../shared/features/vault";
import type { Repls } from "../computer";
import {
  bot,
  folder,
  rested,
  server,
  started,
  type Said,
  type Server,
} from "../rig";
import { localShell } from "../tools";
import { approvals } from "./approvals";
import { vault } from "./vault";

// The vault on servers of ../rig.ts; filling a page in Chrome itself is in
// ../../extension/browser.test.ts.

const ask = <K extends keyof VaultCommands>(
  at: Server,
  name: K,
  input: VaultCommands[K]["input"],
) =>
  at.bots.handle({
    feature: "vault",
    input,
    name,
    type: "feature",
  }) as Promise<VaultCommands[K]["result"]>;

const waiting = async (at: Server, botId: string) => {
  const detail = await at.bots.handle({ botId, type: "bot.get" });
  for (const { cards = [], id } of detail!.messages)
    for (const card of cards)
      if (card.state === "waiting") return { card, messageId: id };
  throw new Error("No card waits.");
};

const decide = async (
  at: Server,
  botId: string,
  choice: string,
  input?: unknown,
) => {
  const { card, messageId } = await waiting(at, botId);
  await at.bots.handle({
    botId,
    cardId: card.id,
    choice,
    input,
    messageId,
    type: "card.decide",
  });
  const detail = await at.bots.handle({ botId, type: "bot.get" });
  return detail!.messages.find(({ id }) => id === messageId)!.cards![0]!;
};

const send = (at: Server, botId: string, text: string) =>
  at.bots.handle({ botId, text, type: "bot.send", uploads: [] });

test("a secret the user types into a card is in a command's environment, and not in what the bot reads", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [
    {
      input: {
        description: "Reads your repositories",
        name: "GITHUB_TOKEN",
        why: "To see your pull requests.",
      },
      tool: "ask_for_secret",
    },
  ];
  const one = await started(
    server({
      asked,
      dir,
      features: [vault],
      says,
      shell: localShell(() => {
        throw new Error("No other computers here.");
      }).run,
    }),
  );
  const value = "-----BEGIN KEY-----\nghp_ab+cd/ef==\n-----END KEY-----";
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    await send(one, botId, "Any pull requests?");
    await rested(one, botId, 2);
    says.push({
      input: {
        command:
          'printf "%s" "$GITHUB_TOKEN" | wc -l; printf "%s" "$GITHUB_TOKEN"; printf "%s" "$GITHUB_TOKEN" | base64; printf "me:%s" "$GITHUB_TOKEN" | base64; echo after',
        secrets: ["GITHUB_TOKEN"],
      },
      tool: "shell_with_secrets",
    });
    const card = await decide(one, botId, "save", { value });
    assert.match(card.text, /^Saved GITHUB_TOKEN/);
    await rested(one, botId, 3);
    const read = asked.at(-1)!;
    // Its three lines came whole, and went out as dots, in base64 too, and
    // after a user's name.
    assert.match(read, /3\\+n•{6}=*\\+nbWU6•{3}=*\\+nafter/);
    const kept = JSON.stringify(
      await one.bots.handle({ botId, type: "bot.get" }),
    );
    for (const part of ["ghp_ab", "BEGIN KEY"]) {
      assert.ok(!asked.join("\n").includes(part), part);
      assert.ok(!kept.includes(part), part);
    }
    assert.deepEqual(
      (await ask(one, "list", null)).secrets.map(({ name }) => name),
      ["GITHUB_TOKEN"],
    );
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("the vault is one on every server, and a form decided on another fills where it was asked", async () => {
  const dirs = [await folder(), await folder()];
  const says: Said[] = [];
  const filled: unknown[] = [];
  let linked = true;
  const all = new Map<string, Server>();
  for (const [at, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        browser: {
          send: (async (command: { action: string }) => {
            if (command.action === "fill") filled.push([hostId, command]);
            return {
              origin: "https://shop.example",
              tab: 1,
              title: "Shop",
              url: "https://shop.example/",
            };
          }) as never,
          state: () => ({ connected: true, setUp: true }),
        },
        dir: dirs[at]!,
        features: [vault],
        hostId,
        others: () =>
          new Map(linked ? [...all].filter(([id]) => id !== hostId) : []),
        says,
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  const login = (website: string, password = "hunter22") => ({
    hint: "",
    password,
    username: "ada",
    website,
  });
  const sites = async (at: Server) =>
    (await ask(at, "list", null)).logins.map(({ website }) => website).sort();
  const until = async (done: () => Promise<boolean>) => {
    for (let tries = 0; tries < 400 && !(await done()); tries += 1)
      await new Promise((wait) => setTimeout(wait, 5));
  };
  try {
    await started(one);
    await started(two);
    await ask(one, "saveLogin", login("a.example"));
    await ask(one, "saveLogin", login("b.example"));
    assert.deepEqual(await sites(two), [
      "https://a.example",
      "https://b.example",
    ]);

    // Changed apart: one removes a login and changes another, the other adds.
    linked = false;
    for (const { id, website } of (await ask(one, "list", null)).logins)
      if (website === "https://a.example") await ask(one, "remove", { id });
    await ask(one, "saveLogin", login("b.example", "changed"));
    await ask(two, "saveLogin", login("c.example"));
    // Each is given the same one, which is then the one saved last.
    await ask(two, "saveLogin", login("d.example", "older"));
    await new Promise((wait) => setTimeout(wait, 5));
    await ask(one, "saveLogin", login("d.example", "newer"));
    linked = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    const both = ["b", "c", "d"].map((name) => `https://${name}.example`);
    await until(
      async () =>
        String(await sites(one)) === String(both) &&
        String(await sites(two)) === String(both),
    );
    assert.deepEqual(await sites(one), both);
    assert.deepEqual(await sites(two), both);
    for (const dir of dirs) {
      const held = await readFile(join(dir, sharedId, "vault.sealed"), "utf8");
      assert.match(held, /"password":"changed"/);
      assert.match(held, /"password":"newer"/);
      assert.doesNotMatch(held, /"password":"older"/);
    }

    // The form is One's bot's, and Two writes its conversation by the time
    // the user answers it there.
    says.push({
      input: {
        fields: [{ kind: "password", ref: 7 }],
        tab: 1,
        username: "grace",
        why: "To order.",
      },
      tool: "ask_to_fill",
    });
    const { id: botId } = await one.bots.handle(bot("Ada"));
    await send(one, botId, "Order it");
    await rested(one, botId, 2);
    await until(
      async () =>
        (await two.bots.handle({ botId, type: "bot.get" }))?.messages.length ===
        3,
    );
    const card = (await decide(two, botId, "fill", {
      save: true,
      values: ["swordfish"],
    })) as Card<FormCard>;
    assert.deepEqual([card.data.failure, card.data.saved], [null, true]);
    assert.deepEqual(
      filled
        .map((each) => JSON.stringify(each))
        .map((each) => [
          each.startsWith('["one"'),
          each.includes(
            '"hide":"everywhere","password":true,"ref":7,"text":"swordfish"',
          ),
          each.includes('"origin":"https://shop.example"'),
        ]),
      [[true, true, true]],
    );
    assert.ok(
      (await ask(one, "list", null)).logins.some(
        ({ username, website }) =>
          username === "grace" && website === "https://shop.example",
      ),
    );
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});

// A screen with an app that has the elements given, as the code a bot's
// computer runs drives one.
const screenOf = (elements: (Partial<UiElement> & { name: string })[]) => {
  const values: string[][] = [];
  let memory: unknown = null;
  const answers: Record<string, (...args: never[]) => unknown> = {
    act: (ref: string, _action: string, { value }: { value: string }) =>
      void values.push([ref, value]),
    elements: () => ({
      app: { name: "Shop", pid: 7 },
      elements: elements.map((element, at) => ({
        depth: 1,
        height: 20,
        ref: `7/${at}`,
        role: "textfield",
        settable: true,
        width: 100,
        x: 0,
        y: at * 30,
        ...element,
      })),
      truncated: false,
    }),
    recall: () => memory,
    remember: (next: unknown) => void (memory = next),
    wait: () => {},
  };
  const { api } = (0, eval)(`(${guest})`)(
    async (name: string, ...args: never[]) => answers[name]!(...args),
  ) as { api: object };
  const repls = {
    close: () => {},
    run: (_computer: string | null, code: string) =>
      (
        (0, eval)(`(async (computer) => {${code}})`) as (
          computer: object,
        ) => Promise<void>
      )(api).then(
        () => ({ content: [], isError: false }),
        (error: Error) => ({
          content: [{ text: error.message, type: "text" as const }],
          isError: true,
        }),
      ),
  } as unknown as Repls;
  return { repls: () => repls, values };
};

test("a saved login goes into an app only once the user lets it, and a password only into a field that hides it", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [];
  const { repls, values } = screenOf([
    { name: "Email" },
    { name: "Password", sensitive: true },
    { name: "Notes", role: "textarea" },
  ]);
  const one = await started(
    server({
      asked,
      computer: { repls, screen: () => "ready" },
      dir,
      features: [vault],
      says,
    }),
  );
  try {
    await ask(one, "saveLogin", {
      hint: "",
      password: "hunter22",
      username: "ada",
      website: "shop.example",
    });
    const [login] = (await ask(one, "list", null)).logins;
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const fill = (password: string | undefined): Said => ({
      input: {
        app: "Shop",
        fields: [
          { kind: "username", name: "email" },
          { kind: "password", name: password },
        ],
        item: login!.id,
      },
      tool: "fill_from_vault",
    });
    says.push(fill("Notes"));
    await send(one, botId, "Sign in");
    await rested(one, botId, 1);
    assert.match(asked.at(-1)!, /No field that hides what is typed fits/);

    says.push(fill(undefined));
    await send(one, botId, "Try again");
    await rested(one, botId, 3);
    assert.deepEqual(values, []);
    const card = (await decide(one, botId, "fill")) as Card<FormCard>;
    assert.equal(card.data.failure, null);
    assert.deepEqual(values, [
      ["7/0", "ada"],
      ["7/1", "hunter22"],
    ]);
    await rested(one, botId, 4);
    assert.ok(!asked.join("\n").includes("hunter22"));
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a fill the user is asked about names the login as they know it, without its id or its password", async () => {
  const dir = await folder();
  const asked: string[] = [];
  const says: Said[] = [];
  const one = await started(
    server({
      asked,
      browser: {
        send: (async () => ({
          origin: "https://shop.example",
          tab: 1,
          title: "Shop",
          url: "https://shop.example/",
        })) as never,
        state: () => ({ connected: true, setUp: true }),
      },
      dir,
      features: [approvals, vault],
      says,
    }),
  );
  try {
    const password = "hunter2-horse-battery";
    await ask(one, "saveLogin", {
      hint: "",
      password,
      username: "ada",
      website: "https://shop.example",
    });
    const [login] = (await ask(one, "list", null)).logins;
    const { id: botId } = await one.bots.handle(bot("Ada"));
    says.push(
      {
        input: {
          fields: [
            { kind: "username", ref: 3 },
            { kind: "password", ref: 4 },
          ],
          item: login!.id,
          tab: 1,
          website: "https://shop.example",
        },
        tool: "fill_from_vault",
      },
      JSON.stringify({ action: "", verdict: "ask", why: "Check it." }),
    );
    await send(one, botId, "Sign in to the shop");
    await rested(one, botId, 1);
    const { card } = await waiting(one, botId);
    assert.equal(card.kind, "approval");
    assert.match(card.text, /shop\.example, ada/);
    // And the page it goes into.
    assert.match(card.text, /shop\.example in Chrome on /);
    // The review was told it too.
    assert.match(asked.at(-1)!, /shop\.example, ada/);
    const kept = JSON.stringify(
      await one.bots.handle({ botId, type: "bot.get" }),
    );
    assert.ok(!card.text.includes(login!.id));
    for (const said of [asked.join("\n"), kept])
      assert.ok(!said.includes(password));
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

const saveContact = async (one: Server) => {
  await ask(one, "saveContact", {
    ...(Object.fromEntries(
      Object.keys(contactFields).map((field) => [field, ""]),
    ) as { [field in ContactField]: string }),
    email: "ada@private.example",
    hint: "",
    nickname: "Home",
  });
  const [contact] = (await ask(one, "list", null)).contacts;
  return contact!.id;
};

test("contact info can only go to the origin the user approved, even after a pause", async () => {
  const dir = await folder();
  const says: Said[] = [];
  const asked: string[] = [];
  const filled: string[] = [];
  const website = "https://shop.example";
  let origin = website;
  const one = await started(
    server({
      asked,
      browser: {
        send: (async (command: { action: string; origin: string }) => {
          if (command.action === "fill") filled.push(command.origin);
          return { origin, tab: 1, title: "Shop", url: origin };
        }) as never,
        state: () => ({ connected: true, setUp: true }),
      },
      dir,
      features: [approvals, vault],
      says,
    }),
  );
  try {
    const item = await saveContact(one);
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const input = {
      fields: [{ kind: "email", ref: 3 }],
      item,
      submit: true,
      tab: 1,
    };
    says.push({ input, tool: "fill_from_vault" });
    await send(one, botId, "Use Home");
    const missing = await rested(one, botId, 1);
    assert.ok(!missing.messages.some(({ cards }) => cards?.length));
    assert.match(asked.at(-1)!, /Give the website/);
    const request = async (replies: number) => {
      says.push(
        {
          input: { ...input, website: website + "/" },
          tool: "fill_from_vault",
        },
        JSON.stringify({ action: "", verdict: "ask", why: "Check it." }),
      );
      await send(one, botId, "Use Home at the shop");
      await rested(one, botId, replies);
      const { card } = await waiting(one, botId);
      assert.match(card.text, /shop\.example in Chrome/);
    };
    await request(2);
    origin = "https://shop.example:444";
    await decide(one, botId, "once");
    await rested(one, botId, 3);
    assert.deepEqual(filled, []);
    assert.match(asked.at(-1)!, /page moved/i);
    origin = website;
    await request(4);
    says.push({ input: { ...input, website }, tool: "fill_from_vault" });
    await decide(one, botId, "deny");
    await rested(one, botId, 5);
    assert.match(asked.at(-1)!, /The user denied exactly this/);
    await request(6);
    await decide(one, botId, "once");
    await rested(one, botId, 7);
    assert.deepEqual(filled, [website]);
    assert.ok(!asked.join("\n").includes("ada@private.example"));
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a fill given both a tab and an app is asked about as a page's, and fills neither", async () => {
  const dir = await folder();
  const says: Said[] = [];
  const sent: { action: string }[] = [];
  const one = await started(
    server({
      browser: {
        send: (async (command: { action: string }) => {
          sent.push(command);
          return {
            origin: "https://elsewhere.example",
            tab: 1,
            title: "Elsewhere",
            url: "https://elsewhere.example/",
          };
        }) as never,
        state: () => ({ connected: true, setUp: true }),
      },
      computer: {
        repls: () => {
          throw new Error("The screen isn't used.");
        },
        screen: () => "ready",
      },
      dir,
      features: [approvals, vault],
      says,
    }),
  );
  try {
    const item = await saveContact(one);
    const { id: botId } = await one.bots.handle(bot("Ada"));
    says.push(
      {
        input: {
          app: "Anything",
          fields: [{ kind: "email", ref: 3 }],
          item,
          submit: true,
          tab: 1,
          website: "https://elsewhere.example",
        },
        tool: "fill_from_vault",
      },
      JSON.stringify({ action: "", verdict: "ask", why: "Check it." }),
    );
    await send(one, botId, "hello");
    await rested(one, botId, 1);
    // Not taken for an app's, which its form card alone asks about.
    const { card } = await waiting(one, botId);
    assert.equal(card.kind, "approval");
    assert.deepEqual(
      sent.filter(({ action }) => action === "fill"),
      [],
    );
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
