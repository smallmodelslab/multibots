import { originOf } from "../../shared/features/vault";

// The logins of another password manager, from the CSV file it exports, read
// in the window: 1Password, Apple Passwords, Bitwarden, Chrome, Edge, Firefox
// and LastPass, told apart by nothing but what their columns are called.

// The largest file taken, 5 MB.
export const largestCsv = 5 * 1024 * 1024;

export type ImportedLogin = {
  website: string;
  username: string;
  password: string;
  // Why it can't be imported, if it can't.
  problem: string | null;
};

const rowsOf = (text: string) => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some(Boolean)) rows.push(row);
    row = [];
    cell = "";
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[at + 1] === '"') {
        cell += char;
        at += 1;
      } else quoted = false;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") endRow();
    else if (char !== "\r") cell += char;
  }
  endRow();
  return rows;
};

const columns = {
  password: ["password", "login_password"],
  username: ["username", "login_username"],
  website: ["url", "login_uri", "website"],
};

export const loginsOf = (csv: string): ImportedLogin[] => {
  const [head = [], ...rows] = rowsOf(csv.replace(/^﻿/, ""));
  const names = head.map((name) => name.trim().toLowerCase());
  const column = (wanted: string[]) =>
    names.findIndex((name) => wanted.includes(name));
  const [password, username, website] = [
    column(columns.password),
    column(columns.username),
    column(columns.website),
  ];
  if (password < 0 || website < 0)
    throw new Error(
      "This file has no website and password columns. Export your passwords as CSV and choose that file.",
    );
  return rows.map((row) => {
    // Bitwarden puts every address of a login in one column.
    const addresses = (row[website] ?? "").split(/[,\n]/);
    const origins = addresses.flatMap((each) => originOf(each) ?? []);
    const origin = origins.find((each) => each.startsWith("https:"));
    return {
      password: row[password] ?? "",
      problem: !row[password]
        ? "No password"
        : !origins.length
          ? "No website"
          : !origin
            ? "Its website isn't https"
            : null,
      username: (row[username] ?? "").trim(),
      website: origin ?? (row[website] ?? "").trim(),
    };
  });
};
