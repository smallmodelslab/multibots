import type { Mention } from "./useMentions";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// What the user wrote, with each `@` and a name among `mentions` in it set
// apart. The longest name is taken where one begins another.
export const Mentioned = ({
  mentions,
  text,
}: {
  mentions: Mention[];
  text: string;
}) => {
  if (!mentions.length || !text.includes("@")) return text;
  const names = mentions
    .map(({ name }) => name)
    .sort((a, b) => b.length - a.length)
    .map(escaped);
  const parts = text.split(
    new RegExp(
      `(?<![^\\s(])(@(?:${names.join("|")}))(?![\\p{L}\\p{N}_])`,
      "iu",
    ),
  );
  return parts.map((part, index) =>
    // What the pattern took is every other part.
    index % 2 ? (
      <span className="mention" key={index}>
        {part}
      </span>
    ) : (
      part
    ),
  );
};
