import { readFileSync } from "node:fs";

// Windows' logon task carries no environment, so `up` keeps the variables
// the other services carry in a file, and `run --service <file>` takes them
// from it here, imported first, before any module reads one.
const [name, flag, file] = process.argv.slice(2);
if (name === "run" && flag === "--service" && file)
  Object.assign(process.env, JSON.parse(readFileSync(file, "utf8")));
