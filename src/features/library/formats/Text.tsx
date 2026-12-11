import { useMemo } from "react";

import { bytes } from "@/lib/utils";
import { decode } from "./bytes";
import { useFile, type ViewProps } from "./file";

const limit = 2_000_000;
const blockLength = 8_000;

/** Text of any length as blocks of whole lines, each laid out only as it
    scrolls in. A line longer than a block, as in minified code, is cut into
    several. */
function blocksOf(text: string) {
  const blocks: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = text.length;
    if (end - start > blockLength) {
      const line = text.lastIndexOf("\n", start + blockLength);
      end = line > start ? line + 1 : start + blockLength;
      // Not between the halves of one character.
      if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end += 1;
    }
    blocks.push(text.slice(start, end));
    start = end;
  }
  return blocks;
}

export function TextBlocks({ text }: { text: string }) {
  const blocks = useMemo(() => blocksOf(text), [text]);
  return blocks.map((block, index) => (
    <pre
      className="preview-text-block"
      key={index}
      style={{
        containIntrinsicHeight: `auto ${block.split("\n").length * 1.5}em`,
      }}
    >
      {block}
    </pre>
  ));
}

export default function Text(props: ViewProps) {
  const { size } = props.file;
  const text = useFile(props, (read) => decode(read, limit), limit);
  if (text === null) return null;
  return (
    <div className="preview-scroll preview-text">
      <TextBlocks text={text} />
      {size > limit && (
        <p className="preview-note">
          The first {bytes(limit)} of {bytes(size)}.
        </p>
      )}
    </div>
  );
}
