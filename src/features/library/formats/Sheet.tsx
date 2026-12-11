import { useEffect, useMemo, useRef, useState } from "react";

import { Tabs } from "@/features/ui/tabs";
import { damaged, Unreadable } from "./bytes";
import { useFile, type ViewProps } from "./file";
import type { SheetData, SheetReply, SheetRequest } from "./sheet.worker";

// Reading a large workbook takes seconds, so it is done off the window.
const parse = (request: SheetRequest, signal: AbortSignal) =>
  new Promise<SheetData[]>((resolve, reject) => {
    const worker = new Worker(new URL("./sheet.worker.ts", import.meta.url), {
      type: "module",
    });
    signal.addEventListener("abort", () => worker.terminate());
    worker.onerror = () => reject(new Error("The sheet reader failed"));
    worker.onmessage = ({ data }: MessageEvent<SheetReply>) => {
      worker.terminate();
      if ("sheets" in data) resolve(data.sheets);
      else reject(new Unreadable(data.failure ?? damaged));
    };
    worker.postMessage(request, [request.bytes]);
  });

export default function Sheet(props: ViewProps) {
  const { name, type } = props.file;
  const sheets = useFile(props, (bytes, signal) =>
    parse(
      {
        bytes,
        delimited: /\.(csv|tsv)$/i.test(name) || !!type?.startsWith("text/"),
      },
      signal,
    ),
  );
  const [tab, setTab] = useState("0");
  if (!sheets) return null;
  const sheet = sheets[Number(tab)];
  return (
    <div className="preview-sheet">
      {sheet && sheet.rows.length > 0 ? (
        <Grid key={tab} sheet={sheet} />
      ) : (
        <p className="preview-empty">This sheet is empty.</p>
      )}
      {sheet?.cut && (
        <p className="preview-note">
          The first {sheet.rows.length.toLocaleString()} rows.
        </p>
      )}
      {sheets.length > 1 && (
        <Tabs
          className="preview-sheet-tabs"
          onChange={setTab}
          tabs={sheets.map(({ name }, index) => [String(index), name] as const)}
          value={tab}
        />
      )}
    </div>
  );
}

const rowHeight = 24;
const gutter = 52;
const padding = 20;
// What a file counts its columns' widths in.
const characterWidth = 7.5;
// Rows and columns drawn past each edge.
const margin = 6;

const letters = (column: number): string =>
  (column >= 26 ? letters(Math.floor(column / 26) - 1) : "") +
  String.fromCharCode(65 + (column % 26));

const isNumber = (text: string) =>
  /^(?!0\d)[-+(]?\s*[$€£¥]?\s*[-+]?(\d[\d\s,.']*|\.\d+)(e[-+]?\d+)?\s*[%€)]?$/i.test(
    text,
  );

const ruler = document.createElement("canvas").getContext("2d")!;

/** How wide a cell's text is, with the space around it. */
function widthOf(text = "") {
  ruler.font = `13px ${getComputedStyle(document.body).fontFamily}`;
  // Figures are drawn as wide as each other.
  const figures = text.slice(0, 200).replace(/\d/g, "0");
  return ruler.measureText(figures).width + padding;
}

/** Where each column starts, and where the last ends: as wide as the file
    says, or as the first rows need. */
function startsOf({ columns, rows, widths }: SheetData) {
  const starts = [0];
  for (let column = 0; column < columns; column++) {
    const characters = widths[column];
    let width = 64;
    if (characters !== undefined) width = characters * characterWidth;
    else
      for (const row of rows.slice(0, 100))
        width = Math.max(width, Math.min(320, widthOf(row[column])));
    starts.push(starts[column]! + width);
  }
  return starts;
}

/** The last index whose start is at or before `offset`. */
function indexAt(starts: number[], offset: number) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

type Window = { bottom: number; left: number; right: number; top: number };

/** Only the cells in view are in the document. */
function Grid({ sheet }: { sheet: SheetData }) {
  const scroller = useRef<HTMLDivElement>(null);
  const starts = useMemo(() => startsOf(sheet), [sheet]);
  const [view, setView] = useState<Window>({
    bottom: 0,
    left: 0,
    right: 0,
    top: 0,
  });

  useEffect(() => {
    const element = scroller.current!;
    const measure = () => {
      const { clientHeight, clientWidth, scrollLeft, scrollTop } = element;
      const next = {
        bottom: Math.min(
          sheet.rows.length,
          Math.ceil((scrollTop + clientHeight) / rowHeight) + margin,
        ),
        left: Math.max(0, indexAt(starts, scrollLeft) - 1),
        right: Math.min(
          sheet.columns,
          indexAt(starts, scrollLeft + clientWidth) + 2,
        ),
        top: Math.max(0, Math.floor(scrollTop / rowHeight) - margin),
      };
      setView((view) =>
        view.bottom === next.bottom &&
        view.left === next.left &&
        view.right === next.right &&
        view.top === next.top
          ? view
          : next,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [sheet, starts]);

  const rows = Array.from(
    { length: view.bottom - view.top },
    (_, index) => view.top + index,
  );
  const columns = Array.from(
    { length: view.right - view.left },
    (_, index) => view.left + index,
  );
  const width = starts.at(-1)!;
  return (
    <div className="preview-grid" ref={scroller} tabIndex={0}>
      <div className="preview-grid-head" style={{ width: gutter + width }}>
        {columns
          .filter((column) => starts[column + 1]! > starts[column]!)
          .map((column) => (
            <span
              key={column}
              style={{
                left: gutter + starts[column]!,
                width: starts[column + 1]! - starts[column]!,
              }}
            >
              {letters(column)}
            </span>
          ))}
      </div>
      <div
        className="preview-grid-body"
        style={{
          gridTemplateColumns: `${gutter}px ${width}px`,
          height: sheet.rows.length * rowHeight,
        }}
      >
        <div className="preview-grid-side">
          {rows.map((row) => (
            <span key={row} style={{ top: row * rowHeight }}>
              {row + 1}
            </span>
          ))}
        </div>
        <div className="preview-grid-cells">
          <Cells columns={columns} rows={rows} sheet={sheet} starts={starts} />
        </div>
      </div>
    </div>
  );
}

function Cells({
  columns,
  rows,
  sheet,
  starts,
}: {
  columns: number[];
  rows: number[];
  sheet: SheetData;
  starts: number[];
}) {
  const drawn = new Map<string, [row: number, column: number]>();
  const draw = (row: number, column: number) =>
    drawn.set(`${row}:${column}`, [row, column]);
  const [left = 0] = columns;
  const [top = 0] = rows;
  for (const row of rows) {
    // The last cell before those in view may run on into them.
    let before = left - 1;
    while (before >= 0 && !sheet.rows[row]![before]) before--;
    if (before >= 0) draw(row, before);
    for (const column of columns) draw(row, column);
  }
  // And a merged one may start before them and reach them.
  for (const [at, merge] of sheet.merges) {
    const [row, column] = at.split(":").map(Number) as [number, number];
    if (
      row < top + rows.length &&
      row + merge.rows > top &&
      column < left + columns.length &&
      column + merge.columns > left
    )
      draw(row, column);
  }
  return [...drawn].map(([key, [row, column]]) => {
    const cells = sheet.rows[row]!;
    const text = cells[column];
    if (!text) return null;
    const merge = sheet.merges.get(key);
    const number = isNumber(text);
    let end = Math.min(sheet.columns, column + (merge?.columns ?? 1));
    // One in a hidden column isn't shown.
    if (starts[end] === starts[column]) return null;
    // Text runs on over the empty cells after it.
    if (!merge && !number) {
      const needed = starts[column]! + widthOf(text);
      while (end < sheet.columns && !cells[end] && starts[end]! < needed) end++;
    }
    return (
      <span
        className={number ? "is-number" : undefined}
        key={key}
        style={{
          height: rowHeight * (merge?.rows ?? 1) - 1,
          left: starts[column],
          top: row * rowHeight,
          width: starts[end]! - starts[column]!,
        }}
        title={text.length > 30 ? text : undefined}
      >
        {text}
      </span>
    );
  });
}
