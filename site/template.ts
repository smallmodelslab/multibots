// multibots.ca/bots/<id>: a bot its user shares as a copy, as the relay keeps
// it (relay/src/template.ts), filled into the page built from bots/index.html.
// Everything a bot holds was written by whoever shares it, so it is only ever
// text here.

type Read = {
  avatar: string;
  starts: string[][];
  template: {
    instructions: string;
    name: string;
    routines: { instructions: string; title: string }[];
    skills: { content: string; description: string; name: string }[];
  };
};

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (each) => `&#${each.charCodeAt(0)};`);

const section = (title: string, parts: string[]) =>
  parts.length ? `<section><h2>${title}</h2>${parts.join("")}</section>` : "";

const told = (text: string) => `<p class="told">${escape(text)}</p>`;

const shared = (id: string, { avatar, starts, template }: Read) => {
  const { instructions, name, routines, skills } = template;
  return `<div class="face" aria-hidden="true">${avatar}</div>
<h1>${escape(name)}</h1>
<p>Someone shared this bot. Read what it's told before you add it.</p>
<a class="add" href="multibots://app/v1/template?id=${id}">Add to Multibots</a>
<p class="muted">You get a copy of your own, on your computer. It takes <a href="/docs/#download">the Multibots app</a>.</p>
${section("Instructions", instructions.trim() ? [told(instructions)] : [])}
${section(
  "Routines",
  routines.map(
    ({ instructions, title }, index) =>
      `<div class="part"><h3>${escape(title)}</h3>${(starts[index] ?? []).map((start) => `<p class="muted">${escape(start)}</p>`).join("")}${told(instructions)}</div>`,
  ),
)}
${section(
  "Skills",
  skills.map(
    ({ content, description, name }) =>
      `<div class="part"><h3>${escape(name)}</h3>${told(description)}<details><summary>What it says</summary>${told(content)}</details></div>`,
  ),
)}`;
};

const without = (title: string, text: string) =>
  `<h1>${title}</h1><p>${text}</p>`;

export const templatePage = async (
  page: string,
  id: string | undefined,
  relay: (path: string) => Promise<Response>,
) => {
  const fill = (status: number, title: string, bot: string) =>
    new Response(
      page.replace(/%(TITLE|BOT)%/g, (_, what) =>
        what === "BOT" ? bot : escape(title),
      ),
      {
        headers: {
          "cache-control": "no-store",
          "content-type": "text/html; charset=utf-8",
        },
        status,
      },
    );
  const answer = id
    ? await relay(`/templates/${id}`).catch(() => null)
    : new Response(null, { status: 404 });
  if (answer?.ok) {
    const read = (await answer.json()) as Read;
    return fill(200, `${read.template.name} on Multibots`, shared(id!, read));
  }
  return answer?.status === 404
    ? fill(
        404,
        "Multibots",
        without(
          "This bot isn't shared anymore.",
          "Ask whoever sent you the link for a new one.",
        ),
      )
    : fill(
        502,
        "Multibots",
        without(
          "This bot can't be read right now.",
          "Try again in a few minutes.",
        ),
      );
};
