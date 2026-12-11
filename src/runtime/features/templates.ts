import { randomBytes } from "node:crypto";
import { z } from "zod";

import type { GrokRecipe } from "@wrkrsh/multibots-runtime";
import { appearanceOf } from "../../features/avatars/appearance";
import { startedBy, triggersOf } from "../../shared/routines";
import { templateLink } from "../../shared/templateLink";
import {
  templateId,
  templateLimit,
  templateSchema,
  triggerIn,
  triggerOf,
  type SharedTrigger,
  type Template,
  type TemplateCard,
  type TemplatesCommands,
} from "../../shared/features/templates";
import {
  defineCard,
  defineFeature,
  type FeatureHost,
  type TriggerKind,
} from "../features";
import { fromRecipe } from "../grokBot";
import { relay } from "../relay";
import { hookId } from "../webhook";
import { leaksIn } from "./templateLeaks";

// Sharing a bot as a copy: its user sees what a template of it holds in a card
// in its conversation, and publishes that as a link, kept at the relay
// (relay/src/template.ts), whose page shows it and opens the app of whoever
// makes a copy of their own. A template is named there by the hash of a secret
// only the user's servers hold, as a webhook is (../webhook.ts), so only they
// change it and take it down, as they do when its bot is deleted.

// What a bot keeps of its template in `templates.sealed`.
type Kept = {
  // What names its link, from just before it is first published.
  secret?: string;
  // Whether it was, as far as the relay said.
  shared?: boolean;
  // The cards that say where it is shared, and the one that waits.
  cards?: string[];
  waiting?: string;
};
const keptOf = (host: FeatureHost, botId: string) =>
  host.bot(botId).read<Kept>("templates.sealed", {});
const keep = (host: FeatureHost, botId: string, kept: Kept) =>
  host.bot(botId).write("templates.sealed", kept);

// The links to turn off, of bots that are gone or whose sharing failed, which
// every server knows of, by id: each with its secret until the relay has let go
// of it. Unsealed, as what servers merge is: all it opens is a link about to go.
type Leaving = { [id: string]: { secret: string } | { gone: true } };
const leavingFile = "templates.json";

const linkOf = (secret: string) => templateLink(hookId(secret));

const timeoutMs = 20_000;
const ask = async (id: string, request: RequestInit = {}) => {
  let answer: Response;
  try {
    answer = await fetch(`${relay}/templates/${id}`, {
      ...request,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error("Multibots' sharing service can't be reached.");
  }
  // That a link is off is an answer only to whoever reads it.
  if (answer.ok || (answer.status === 404 && !request.method)) return answer;
  throw new Error(
    answer.status === 429
      ? "That was too often. Wait a minute, then try again."
      : answer.status === 413
        ? "This bot is too large to share."
        : `Multibots' sharing service answered ${answer.status}.`,
  );
};
const asOwner = (secret: string, request: RequestInit) =>
  ask(hookId(secret), {
    ...request,
    headers: { authorization: `Bearer ${secret}` },
  });
const takeDown = (secret: string) => asOwner(secret, { method: "DELETE" });

// The servers here, by the folder the feature keeps its files in, with a link
// the relay has yet to let go of: they look again soon.
const left = new Set<string>();

// Turns off the links let go of, unless the relay can't be reached, which the
// next look tries again.
const clear = async (host: FeatureHost) => {
  const { changed, shared } = host;
  const leaving = await shared.read<Leaving>(leavingFile, {});
  let all = true;
  for (const [id, each] of Object.entries(leaving)) {
    if ("gone" in each) continue;
    const down = await takeDown(each.secret).then(
      () => true,
      () => false,
    );
    if (down)
      await shared.update<Leaving>(leavingFile, {}, (now) => ({
        ...now,
        [id]: { gone: true },
      }));
    else all = false;
  }
  if (all) left.delete(shared.folder);
  else if (!left.has(shared.folder)) {
    left.add(shared.folder);
    // A server that sleeps sets when to wake by what changes.
    changed();
  }
};

const letGo = async (host: FeatureHost, secret: string) => {
  await host.shared.update<Leaving>(leavingFile, {}, (leaving) => ({
    ...leaving,
    [hookId(secret)]: { secret },
  }));
  // At once, and without whoever lets it go waiting for the relay.
  void clear(host).catch(() => {});
};

// A trigger a feature adds as it goes in a template, saying what its kind does
// of it, whatever the template says; null for one that doesn't go in one, or
// that this server doesn't know.
const eventIn = (
  host: FeatureHost,
  { on, spec }: { on: string; spec?: unknown },
) => {
  const kind = host.routines.kinds.get(on) as TriggerKind | undefined;
  const read = kind?.input.safeParse(spec);
  const words = read?.success && kind?.shared?.(read.data);
  return words ? { spec: read.data, words } : null;
};

// A template from elsewhere.
const readIn = (host: FeatureHost, given: unknown): Template => {
  const { data: template } = templateSchema.safeParse(given);
  const tooNew = () =>
    new Error("This bot takes a newer Multibots. Update, then retry.");
  if (!template) throw tooNew();
  return {
    ...template,
    routines: template.routines.map((routine) => ({
      ...routine,
      triggers: routine.triggers.map((trigger) => {
        if (trigger.kind !== "event") return trigger;
        const event = eventIn(host, trigger);
        if (!event) throw tooNew();
        return { ...trigger, ...event };
      }),
    })),
  };
};

// What the bot is now, as a template.
const templateOf = async (
  host: FeatureHost,
  botId: string,
): Promise<Template> => {
  const bot = host.bots.list().find(({ id }) => id === botId);
  if (!bot) throw new Error("That bot is gone.");
  const { profile, skills } = await host.bots.recipe(botId);
  const { data: template } = templateSchema.safeParse({
    appearance: appearanceOf(bot),
    instructions: profile.description,
    name: profile.name,
    routines: host.routines.of(botId).flatMap((routine) => {
      const { instructions, title } = routine;
      const triggers = triggersOf(routine).flatMap(
        (trigger): SharedTrigger[] => {
          const shared = triggerOf(trigger);
          if (shared?.kind !== "event") return shared ? [shared] : [];
          const event = eventIn(host, shared);
          return event ? [{ ...shared, ...event }] : [];
        },
      );
      return triggers.length ? [{ instructions, title, triggers }] : [];
    }),
    skills,
  } satisfies Template);
  if (!template || Buffer.byteLength(JSON.stringify(template)) > templateLimit)
    throw new Error("This bot is too large to share.");
  return template;
};

const cardOf = async (
  host: FeatureHost,
  botId: string,
  update: boolean,
): Promise<TemplateCard> => {
  const template = await templateOf(host, botId);
  return { leaks: leaksIn(template), name: template.name, template, update };
};

// What a card that no longer waits still shows, so what it held, secrets among
// it, doesn't stay in the conversation.
const settled = ({
  leaks: _leaks,
  template: _template,
  ...shown
}: TemplateCard): TemplateCard => shown;

// Changes a card, unless its message went.
const changeCard = (
  host: FeatureHost,
  botId: string,
  cardId: string,
  change: Parameters<typeof host.cards.change<TemplateCard>>[2],
) => host.cards.change<TemplateCard>(botId, cardId, change).catch(() => {});

const counted = (count: number, thing: string) =>
  count === 0 ? [] : [`${count} ${thing}${count === 1 ? "" : "s"}`];

export const templates = defineFeature<TemplatesCommands>({
  cards: {
    template: defineCard<TemplateCard>({
      decide: async (card, { choice }, { botId, host }) => {
        const kept = await keptOf(host, botId);
        if (choice === "check")
          return {
            data: await cardOf(host, botId, Boolean(kept.shared)),
            state: "waiting",
          };
        if (choice !== "publish") {
          // One that failed to be shared may be at the relay all the same.
          if (kept.secret && !kept.shared) {
            await letGo(host, kept.secret);
            await keep(host, botId, {});
          }
          return { data: settled(card.data) };
        }
        // The secret is kept first, so whatever the relay has can be taken down.
        const secret = kept.secret ?? randomBytes(32).toString("base64url");
        if (!kept.secret) await keep(host, botId, { ...kept, secret });
        await asOwner(secret, {
          body: JSON.stringify(card.data.template),
          method: "PUT",
        });
        await keep(host, botId, {
          cards: [
            ...(kept.cards ?? []).filter((id) => id !== card.id),
            card.id,
          ],
          secret,
          shared: true,
        });
        return { data: { ...settled(card.data), link: linkOf(secret) } };
      },
      text: ({ choice, data, state }) => {
        const { link, name, off, template, update } = data;
        if (state === "waiting" && template) {
          const { routines, skills } = template;
          const holds = [
            "its instructions",
            ...counted(routines.length, "routine"),
            ...counted(skills.length, "skill"),
          ];
          const listed =
            holds.length > 1
              ? `${holds.slice(0, -1).join(", ")} and ${holds.at(-1)}`
              : holds[0];
          return `${update ? `Update the shared copy of ${name}?` : `Share a copy of ${name}?`} It holds ${listed}, for anyone with the link to see.`;
        }
        if (off)
          return `A copy of ${name} was shared. Its link no longer works.`;
        if (link)
          return `${update ? "Updated the shared copy" : "Shared a copy"} of ${name}: ${link}`;
        return choice
          ? `Didn't ${update ? "update the shared copy" : "share a copy"} of ${name}.`
          : `A newer card asks about the copy of ${name}.`;
      },
    }),
  },
  commands: {
    add: async ({ id, template }, { host }) => {
      const { appearance, instructions, name, routines, skills } = readIn(
        host,
        template,
      );
      const recipe: GrokRecipe = {
        memory: [],
        plugins: [],
        profile: { description: instructions, name },
        routines: [],
        skills,
      };
      const { files, instructions: told } = fromRecipe(recipe);
      const { hue, ...accessories } = appearance;
      const timeZone = host.timeZone();
      const { kinds } = host.routines;
      return host.bots.create({
        accessories,
        files,
        hue,
        id: z.uuid().parse(id),
        instructions: told,
        name,
        recipe,
        routines: routines.map(({ instructions, title, triggers }) => ({
          // Until the user turns it on.
          enabled: false,
          instructions,
          ...startedBy(
            triggers.map((each) => {
              const trigger = triggerIn(each, timeZone);
              return trigger.kind === "event"
                ? {
                    ...trigger,
                    words: kinds.get(trigger.on)!.text(trigger.spec),
                  }
                : trigger;
            }),
          ),
          title,
        })),
      });
    },
    build: async (_input, { botId, host }) => {
      const kept = await keptOf(host, botId!);
      const { id } = await host.cards.show(
        botId!,
        "template",
        await cardOf(host, botId!, Boolean(kept.shared)),
      );
      // One at a time waits.
      if (kept.waiting)
        await changeCard(host, botId!, kept.waiting, ({ data, state }) =>
          state === "waiting" ? { data: settled(data), state: "done" } : {},
        );
      await keep(host, botId!, { ...kept, waiting: id });
      return null;
    },
    read: async ({ id }, { host }) => {
      if (!templateId.test(id)) return null;
      const answer = await ask(id);
      if (answer.status === 404) return null;
      const { template } = (await answer.json()) as { template: unknown };
      return readIn(host, template);
    },
    remove: async (_input, { botId, host }) => {
      const { cards = [], secret, waiting } = await keptOf(host, botId!);
      if (secret) await takeDown(secret);
      await keep(host, botId!, waiting ? { waiting } : {});
      for (const cardId of cards)
        await changeCard(host, botId!, cardId, ({ data }) => ({
          data: { ...data, off: true },
        }));
      // What waits would no longer update anything.
      if (waiting)
        await changeCard(host, botId!, waiting, ({ data, state }) =>
          state === "waiting" ? { data: { ...data, update: false } } : {},
        );
      return null;
    },
    shared: async (_input, { botId, host }) => {
      const { secret, shared } = await keptOf(host, botId!);
      return secret && shared ? { link: linkOf(secret) } : null;
    },
  },
  // A link that is gone stays gone, and one only the older knows of is taken
  // down too. A bot's own link is as it was last left.
  merge: (file, older, newer) => {
    if (file !== leavingFile) return undefined;
    const both: Leaving = { ...(newer as Leaving) };
    for (const [id, each] of Object.entries(older as Leaving))
      if (!both[id] || "gone" in each) both[id] = each;
    return both;
  },
  name: "templates",
  next: ({ shared }, now) => (left.has(shared.folder) ? now + 15_000 : null),
  onDelete: async ({ botId, host }) => {
    const { secret } = await keptOf(host, botId);
    if (secret) await letGo(host, secret);
  },
  tick: clear,
});
