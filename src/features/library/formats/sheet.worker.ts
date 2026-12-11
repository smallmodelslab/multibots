import { read } from "@e965/xlsx";

import { decode, locked, refuseLocked, Unreadable } from "./bytes";

export type Merge = { columns: number; rows: number };
export type SheetData = {
  columns: number;
  /** The text of each cell that has any. */
  rows: (string | undefined)[][];
  /** Cells covering more than their own place, by "row:column". */
  merges: Map<string, Merge>;
  name: string;
  /** Whether the file has more rows than are here. */
  cut: boolean;
  /** Each column's width where the file gives one, in characters. */
  widths: (number | undefined)[];
};
export type SheetRequest = { bytes: ArrayBuffer; delimited: boolean };
export type SheetReply = { sheets: SheetData[] } | { failure: string | null };

const limit = 20_000;

// Anything else would be read as one long line of text.
const isWorkbook = (bytes: ArrayBuffer) => {
  const [a, b] = new Uint8Array(bytes);
  return (
    (a === 0x50 && b === 0x4b) ||
    (a === 0xd0 && b === 0xcf) ||
    a === 0x09 ||
    !new Uint8Array(bytes).includes(0)
  );
};

function parse({ bytes, delimited }: SheetRequest): SheetData[] {
  refuseLocked(bytes);
  if (!delimited && !isWorkbook(bytes)) throw new Error("Not a workbook");
  // Styles, for the widths of the columns.
  const options = {
    cellStyles: true,
    dense: true,
    // One more, to tell a sheet that goes on.
    sheetRows: limit + 1,
  } as const;
  const book = delimited
    ? // As written: 007 isn't 7, and 2026-01-02 isn't 1/2/26.
      read(decode(bytes), { ...options, raw: true, type: "string" })
    : read(bytes, options);
  const shown = book.SheetNames.filter(
    (_, index) => !book.Workbook?.Sheets?.[index]?.Hidden,
  );
  return shown.map((name) => {
    const sheet = book.Sheets[name]!;
    const rows = Array.from(sheet["!data"] ?? [], (row) =>
      (row ?? []).map((cell) => {
        const text = cell?.w ?? (cell?.v === undefined ? "" : String(cell.v));
        return text || undefined;
      }),
    );
    const cut = rows.length > limit;
    rows.length = Math.min(rows.length, limit);
    // Formatting alone can stretch a sheet to its last possible cell.
    while (rows.length > 0 && !rows.at(-1)?.some(Boolean)) rows.pop();
    const merges = new Map<string, Merge>();
    for (const { e, s } of sheet["!merges"] ?? [])
      merges.set(`${s.r}:${s.c}`, {
        columns: e.c - s.c + 1,
        rows: e.r - s.r + 1,
      });
    return {
      columns: rows.reduce(
        (most, row) => Math.max(most, row.findLastIndex(Boolean) + 1),
        0,
      ),
      cut,
      merges,
      name,
      rows,
      widths: (sheet["!cols"] ?? []).map((column) =>
        column?.hidden ? 0 : column?.wch,
      ),
    };
  });
}

self.onmessage = ({ data }: MessageEvent<SheetRequest>) => {
  let reply: SheetReply;
  try {
    reply = { sheets: parse(data) };
  } catch (error) {
    reply = {
      failure:
        error instanceof Unreadable
          ? error.message
          : /password/i.test(String(error))
            ? locked
            : null,
    };
  }
  self.postMessage(reply);
};
