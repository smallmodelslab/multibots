// Keeps secret values out of what a bot reads: a command's output
// (src/runtime/tools.ts) and what its Chrome tabs say (src/extension).

export const concealed = "•••";

// What base64 has of a value wherever it is in what was encoded, such as after
// the user's name of a Basic sign-in: at each of the three places a byte can
// have in a group, the characters that are the value's alone, and the last one
// too where the value ends what was encoded. With each line of a long one, as
// base64 and PEM files break them.
const encoded = (value: string) => {
  const bytes = String.fromCharCode(...new TextEncoder().encode(value));
  return [0, 1, 2]
    .flatMap((before) => {
      const text = btoa("\0".repeat(before) + bytes).replace(/=+$/, "");
      const last = text.slice(before && before + 1);
      const own = (before + bytes.length) % 3 ? last.slice(0, -1) : last;
      const lines = before
        ? []
        : [64, 76].flatMap((width) =>
            own.length > width
              ? (last.match(new RegExp(`.{1,${width}}`, "g")) ?? [])
              : [],
          );
      return [own, last, ...lines];
    })
    .flatMap((text) => [text, text.replaceAll("+", "-").replaceAll("/", "_")])
    .filter((text) => text.length >= 8);
};

// A value as programs and pages print it: as it is, in JSON, in an address
// and in base64, and each long line of one of several, such as a key file's.
// One of fewer than four characters is in too much else to be told apart.
export const formsOf = (value: string) =>
  [
    value,
    value.trim(),
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    new URLSearchParams([["", value]]).toString().slice(1),
    ...encoded(value),
    ...(value.includes("\n")
      ? value
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length >= 12)
      : []),
  ].filter((form) => form.length >= 4);

// Longest first, so no part of a value is left of one that holds another.
const ordered = (forms: string[]) =>
  [...new Set(forms)].sort((a, b) => b.length - a.length);

export const conceal = (text: string, forms: string[]) => {
  for (const form of ordered(forms))
    if (text.includes(form)) text = text.replaceAll(form, concealed);
  return text;
};

// The same for text that comes in pieces: the start of a value at a piece's
// end waits for the next.
export const concealing = (forms: string[], take: (text: string) => void) => {
  const sorted = ordered(forms);
  const longest = sorted[0]?.length ?? 0;
  let held = "";
  return {
    add: (text: string) => {
      if (!longest) return take(text);
      held = conceal(held + text, sorted);
      let from = Math.max(0, held.length - longest + 1);
      while (
        from < held.length &&
        !sorted.some((form) => form.startsWith(held.slice(from)))
      )
        from += 1;
      if (from) take(held.slice(0, from));
      held = held.slice(from);
    },
    end: () => {
      if (held) take(held);
      held = "";
    },
  };
};
