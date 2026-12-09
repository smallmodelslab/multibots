import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
  createLogRecord,
  ERROR,
  formatLogLine,
  type ClientLogFields,
} from "@wrkrsh/client-log";
import { activeFlags, captureError } from "./analytics";
import { VERSION } from "./release";
import { logFolder } from "./service";

// This run of the runtime, which its log records name.
const session = randomUUID();

// An error the runtime recovers from, in its log, runtime.jsonl in the data
// folder's logs, in its session (docs/diagnostics.md in the monorepo), and
// in analytics. Fields name things, never secrets.
export const logError = (
  scope: string,
  msg: string,
  fields?: ClientLogFields,
) => {
  const line = formatLogLine(
    createLogRecord(
      { flags: activeFlags(), session, source: "runtime", version: VERSION },
      ERROR,
      scope,
      msg,
      fields,
    ),
  );
  process.stderr.write(line);
  const folder = logFolder();
  void mkdir(folder, { recursive: true })
    .then(() => appendFile(join(folder, "runtime.jsonl"), line))
    .catch(() => {});
  captureError(scope, msg, fields?.error);
};
