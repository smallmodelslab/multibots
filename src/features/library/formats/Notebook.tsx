import { useMemo, useState } from "react";

import { Markdown } from "@/features/messages/Markdown";
import { damaged, decode, Unreadable } from "./bytes";
import { useFile, type ViewProps } from "./file";
import { framed } from "./frame";
import { TextBlocks } from "./Text";

// The parts of https://nbformat.readthedocs.io that are drawn. Text is a
// string or its lines.
type Lines = string | string[];
type Output = {
  data?: Record<string, unknown>;
  ename?: string;
  evalue?: string;
  output_type: string;
  text?: Lines;
  traceback?: string[];
};
type Cell = {
  cell_type: string;
  execution_count?: number | null;
  outputs?: Output[];
  source?: Lines;
};

const join = (lines: unknown) =>
  Array.isArray(lines) ? lines.join("") : String(lines ?? "");

// The colours a terminal would draw.
// oxlint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");

function parse(bytes: ArrayBuffer): Cell[] {
  const { cells } = JSON.parse(decode(bytes)) as { cells?: Cell[] };
  if (!Array.isArray(cells)) throw new Unreadable(damaged);
  return cells;
}

export default function Notebook(props: ViewProps) {
  const cells = useFile(props, parse);
  if (!cells) return null;
  return (
    <div className="preview-scroll">
      <div className="preview-column preview-notebook">
        {cells.map((cell, index) => (
          <section key={index}>
            <NotebookCell cell={cell} />
          </section>
        ))}
      </div>
    </div>
  );
}

function NotebookCell({ cell }: { cell: Cell }) {
  const source = join(cell.source);
  if (cell.cell_type === "markdown")
    return (
      <div className="preview-markdown">
        <Markdown text={source} />
      </div>
    );
  return (
    <>
      <div className="preview-code">
        <span className="preview-code-count">{cell.execution_count}</span>
        <div>
          <TextBlocks text={source} />
        </div>
      </div>
      {cell.outputs?.map((output, index) => (
        <div className="preview-output" key={index}>
          <NotebookOutput output={output} />
        </div>
      ))}
    </>
  );
}

const pictures = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// An output comes in several forms, of which the richest is drawn.
function NotebookOutput({ output }: { output: Output }) {
  const { data = {} } = output;
  const picture = pictures.find((type) => type in data);
  if (picture)
    return (
      <img
        alt={plain(join(data["text/plain"]))}
        src={`data:${picture};base64,${join(data[picture]).replace(/\s/g, "")}`}
      />
    );
  if ("image/svg+xml" in data)
    return (
      <img
        alt=""
        src={`data:image/svg+xml,${encodeURIComponent(join(data["image/svg+xml"]))}`}
      />
    );
  if ("text/html" in data) return <HtmlOutput html={join(data["text/html"])} />;
  if ("text/markdown" in data)
    return <Markdown text={join(data["text/markdown"])} />;
  if (output.output_type === "error")
    return (
      <div className="preview-output-error">
        <TextBlocks
          text={plain(
            output.traceback?.join("\n") || `${output.ename}: ${output.evalue}`,
          )}
        />
      </div>
    );
  return <TextBlocks text={plain(join(output.text ?? data["text/plain"]))} />;
}

const outputStyle = `
:root { color-scheme: light dark; }
body { font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; }
table { border-collapse: collapse; border: 0; }
th, td { border: 0; border-bottom: 1px solid color-mix(in srgb, currentColor 14%, transparent); padding: 4px 10px; text-align: right; }
`;

/** A table, most often: as tall as it is, to a limit, past which it scrolls.
    Measured as it is laid out, which waits until it scrolls in. */
function HtmlOutput({ html }: { html: string }) {
  const [height, setHeight] = useState(1);
  const source = useMemo(() => framed(html, outputStyle), [html]);
  return (
    <iframe
      className="preview-output-frame"
      onLoad={({ currentTarget: frame }) => {
        const { body } = frame.contentDocument!;
        new ResizeObserver(() =>
          setHeight(Math.min(800, Math.max(1, body.scrollHeight))),
        ).observe(body);
      }}
      // So its height can be read. Nothing in it runs.
      sandbox="allow-popups allow-same-origin"
      srcDoc={source}
      style={{ height }}
      title="Output"
    />
  );
}
