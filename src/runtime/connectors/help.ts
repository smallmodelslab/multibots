import type { Tool } from "@modelcontextprotocol/client";

import { methodNames } from "./names";

// What an app's methods take and do, for the bot to read: each as it is
// called in the code, its argument as a type.

type Schema = {
  $ref?: string;
  anyOf?: Schema[];
  const?: unknown;
  description?: string;
  enum?: unknown[];
  items?: Schema;
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  type?: string | string[];
  $defs?: Record<string, Schema>;
  definitions?: Record<string, Schema>;
};

const deepest = 6;

const typeOf = (schema: Schema, root: Schema, depth: number): string => {
  if (schema.$ref) {
    const [, , name = ""] = schema.$ref.split("/");
    const found = (root.$defs ?? root.definitions)?.[name];
    return found && depth < deepest ? typeOf(found, root, depth + 1) : "any";
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum)
    return schema.enum.map((each) => JSON.stringify(each)).join(" | ");
  const either = schema.anyOf ?? schema.oneOf;
  if (either)
    return [
      ...new Set(
        either
          .filter(({ type }) => type !== "null")
          .map((each) => typeOf(each, root, depth)),
      ),
    ].join(" | ");
  const types = [schema.type ?? (schema.properties ? "object" : "any")].flat();
  return types
    .filter((type) => type !== "null")
    .map((type) => {
      if (type === "array") {
        const of = typeOf(schema.items ?? {}, root, depth);
        return / \| /.test(of) ? `(${of})[]` : `${of}[]`;
      }
      if (type === "integer") return "number";
      if (type !== "object" || !schema.properties) return type;
      if (depth >= deepest) return "object";
      const pad = "  ".repeat(depth + 1);
      const fields = Object.entries(schema.properties).map(([name, field]) => {
        const said = field.description?.replace(/\s+/g, " ").trim();
        return `${said ? `${pad}// ${said}\n` : ""}${pad}${/^[\w$]+$/.test(name) ? name : JSON.stringify(name)}${schema.required?.includes(name) ? "" : "?"}: ${typeOf(field, root, depth + 1)};`;
      });
      return fields.length
        ? `{\n${fields.join("\n")}\n${"  ".repeat(depth)}}`
        : "{}";
    })
    .join(" | ");
};

export const methodHelp = (id: string, method: string, tool: Tool) => {
  const schema = tool.inputSchema as Schema;
  const takes = Object.keys(schema.properties ?? {}).length
    ? typeOf(schema, schema, 0)
    : "";
  return `await ${id}${/^[\w$]+$/.test(method) ? `.${method}` : `[${JSON.stringify(method)}]`}(${takes})${tool.description ? `\n\n${tool.description.trim()}` : ""}`;
};

// Every method, with what its description begins with.
export const appHelp = (id: string, name: string, tools: Tool[]) => {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const lines = [
    ...methodNames(
      id,
      tools.map((tool) => tool.name),
    ),
  ].map(([method, tool]) => {
    const said = byName.get(tool)?.description?.replace(/\s+/g, " ").trim();
    const first = said?.split(/(?<=[.!?])\s/)[0];
    return `- ${method}${first ? `: ${first.length > 200 ? `${first.slice(0, 199)}…` : first}` : ""}`;
  });
  return `${name}. help(${id}.<method>) says what one takes.\n${lines.join("\n")}`;
};

// What a method was given, as the tool takes it: an object as it is, and
// words or numbers before it as what the tool needs first, so
// `gmail.search("from:stripe")` is a search for that.
export const inputOf = (tool: Tool, args: unknown[]) => {
  const plain = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const rest = args.filter((each) => each !== null && each !== undefined);
  const last = rest.at(-1);
  const named = plain(last) ? last : {};
  const bare = plain(last) ? rest.slice(0, -1) : rest;
  if (!bare.length) return named;
  const { properties = {}, required = [] } = tool.inputSchema as Schema;
  const order = [
    ...required,
    ...Object.keys(properties).filter((name) => !required.includes(name)),
  ].filter((name) => !Object.hasOwn(named, name));
  if (bare.length > order.length)
    throw new Error(
      `${tool.name} takes ${Object.keys(properties).length ? `an object with ${Object.keys(properties).join(", ")}` : "nothing"}.`,
    );
  return {
    ...Object.fromEntries(bare.map((value, at) => [order[at]!, value])),
    ...named,
  };
};
