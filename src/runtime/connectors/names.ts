// What an app and its tools are called in the code a bot writes.

// The names its REPL has of its own, or the language does, which no app and
// no variable takes.
const taken = new Set(
  "abstract arguments await boolean break byte case catch char class console const continue debugger default delete do double else enum eval export extends false final finally float for function goto help if implements import in instanceof int interface let long native new null package private protected public return short static super switch synchronized this throw throws transient true try typeof undefined var void volatile wait while with yield".split(
    " ",
  ),
);

// An id for an app the user named: small letters and digits, a letter
// first, and one nothing has yet.
export const idFor = (name: string, used: (id: string) => boolean) => {
  const plain = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/^[0-9]+/, "")
    .slice(0, 30);
  const base = plain || "app";
  for (let n = 1; ; n += 1) {
    const id = n === 1 ? base : `${base}${n}`;
    if (!taken.has(id) && !used(id)) return id;
  }
};

// A name without its capitals and separators, which is how one is found, so
// `notion-create-pages`, `createPages` and `create_pages` are the same.
const bare = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

// What each tool of an app is called there: its name without the app's, in
// camel case, as `createPages` is `notion-create-pages`; its own name when
// that would be another's too, or is no name there.
export const methodNames = (id: string, tools: string[]) => {
  const short = (tool: string) => {
    const words = tool.split(/[^A-Za-z0-9]+/).filter(Boolean);
    if (words.length > 1 && bare(words[0]!) === bare(id)) words.shift();
    return words
      .map((word, at) =>
        at
          ? word[0]!.toUpperCase() + word.slice(1)
          : word[0]!.toLowerCase() + word.slice(1),
      )
      .join("");
  };
  const times = new Map<string, number>();
  for (const tool of tools)
    times.set(short(tool), (times.get(short(tool)) ?? 0) + 1);
  return new Map(
    tools.map((tool) => {
      const name = short(tool);
      return [
        times.get(name) === 1 && /^[A-Za-z]/.test(name) && name !== "then"
          ? name
          : tool,
        tool,
      ] as const;
    }),
  );
};

// The tool a bot means by a name, its own or the one it has there.
export const toolNamed = (id: string, tools: string[], name: string) => {
  const names = methodNames(id, tools);
  const exact = names.get(name) ?? tools.find((tool) => tool === name);
  if (exact) return exact;
  const wanted = bare(name);
  const alike = [...names].filter(
    ([method, tool]) => bare(method) === wanted || bare(tool) === wanted,
  );
  return alike.length === 1 ? alike[0]![1] : undefined;
};
