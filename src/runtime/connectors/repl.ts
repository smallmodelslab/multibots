import type { CallToolResult } from "@modelcontextprotocol/client";
import { parse, type Node, type Pattern, type Program } from "acorn";
import type {
  QuickJSContext,
  QuickJSDeferredPromise,
  QuickJSRuntime,
} from "quickjs-emscripten-core";

import type { ReplPart, ReplResult } from "../computer";

// Where a bot's code runs that uses the connectors: one JavaScript REPL of a
// run, as the other wrkrsh products have (packages/repl-rust). Variables last
// between its cells, and a cell's last value is printed. It is a QuickJS of
// its own, so the code reaches the apps and nothing else: not this computer,
// its files or the network.

const stackLimit = 256 * 1024;
// Code runs on the runtime's own thread, so a stretch of it that waits for
// nothing is stopped before anyone notices.
const burstMs = 1500;
const textLimit = 32_000;
const imageLimit = 8;

// What the code reaches: what an app calls what it was asked with, by the
// method's name there and what it was given.
export type Apps = {
  // Each app's id, with its methods as far as they are known.
  ids: { [id: string]: string[] };
  call: (
    app: string,
    method: string,
    args: unknown[],
    signal: AbortSignal,
  ) => Promise<CallToolResult>;
  // What an app, or one of its methods, says of itself.
  help: (app: string, method: string | null) => Promise<string>;
};

const own = ["console", "help", "wait"];

// Every name a pattern gives a value.
const bound = (pattern: Pattern): string[] => {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name];
    case "ObjectPattern":
      return pattern.properties.flatMap((property) =>
        bound(
          property.type === "RestElement" ? property.argument : property.value,
        ),
      );
    case "ArrayPattern":
      return pattern.elements.flatMap((element) =>
        element ? bound(element) : [],
      );
    case "RestElement":
      return bound(pattern.argument);
    case "AssignmentPattern":
      return bound(pattern.left);
    default:
      return [];
  }
};

// A cell as a script: what it declares at its top becomes the REPL's, for
// the cells after it, assigned in an async function whose value is the
// cell's last: an expression's, or what its last line declares.
export const scriptOf = (code: string, apps: string[]) => {
  const program: Program = parse(code, {
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    ecmaVersion: "latest",
  });
  const names = new Set<string>();
  const declare = (declared: string[]) => {
    for (const name of declared) {
      if (apps.includes(name) || own.includes(name))
        throw new SyntaxError(
          `${name} is ${apps.includes(name) ? "an app's" : "the REPL's own"} name here: give the variable another.`,
        );
      names.add(name);
    }
    return declared;
  };
  const text = (node: Node) => code.slice(node.start, node.end);
  // A function is there before the line that declares it.
  const hoisted: string[] = [];
  const last = program.body.at(-1);
  const body = program.body.map((statement) => {
    switch (statement.type) {
      case "FunctionDeclaration": {
        const name = statement.id!.name;
        declare([name]);
        hoisted.push(`${name} = ${text(statement)};`);
        return "";
      }
      case "ClassDeclaration": {
        const name = statement.id!.name;
        declare([name]);
        return `${name} = ${text(statement)};`;
      }
      case "VariableDeclaration": {
        const declared: string[] = [];
        const set = statement.declarations.map(({ id, init }) => {
          declared.push(...declare(bound(id)));
          return `(${text(id)} = ${init ? `(${text(init)})` : "undefined"});`;
        });
        const value =
          declared.length === 1 ? declared[0]! : `({ ${declared.join(", ")} })`;
        return `${set.join(" ")}${statement === last ? ` return ${value};` : ""}`;
      }
      case "ExpressionStatement":
        return statement === last
          ? `return (${text(statement.expression)});`
          : `${text(statement)};`;
      // Ended as JavaScript would have where the code left that out.
      default:
        return `${text(statement)};`;
    }
  });
  return `${names.size ? `var ${[...names].join(", ")};` : ""}__cell(async () => {${hoisted.join("\n")}
${body.join("\n")}
});`;
};

// The REPL's side: the apps, each an object that takes any method, since
// what an app can do is asked of it; console, help and wait; and how a value
// is printed.
const bootstrap = (ids: Apps["ids"]) => `(() => {
  const { __call, __done, __help, __log, __n, __wait } = globalThis;
  for (const name of ["__call", "__done", "__help", "__log", "__n", "__wait"]) delete globalThis[name];
  const own = (name, value) => Object.defineProperty(globalThis, name, { value });
  const apps = new Map(), methods = new Map();

  const app = (id, known) => {
    const made = new Map();
    const method = (name) => {
      if (!made.has(name)) {
        const call = async (...args) => JSON.parse(await __call(id, name, JSON.stringify(args)));
        methods.set(call, [id, name]);
        made.set(name, call);
      }
      return made.get(name);
    };
    return new Proxy({}, {
      get: (_, name) => typeof name === "string" && name !== "then" && name !== "toJSON" ? method(name) : undefined,
      getOwnPropertyDescriptor: (_, name) =>
        known.includes(name) ? { configurable: true, enumerable: true, value: method(name) } : undefined,
      has: (_, name) => known.includes(name),
      ownKeys: () => known,
      set: (_, name) => { throw new TypeError(id + "." + String(name) + " can't be changed"); },
    });
  };
  for (const [id, known] of Object.entries(${JSON.stringify(ids)})) {
    const made = app(id, known);
    apps.set(made, id + ": " + known.join(", "));
    own(id, made);
  }

  const show = (value) => {
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    const within = [];
    const plain = function (key, item) {
      while (within.length && within.at(-1) !== this) within.pop();
      if (typeof item === "function") return "[function" + (methods.has(item) ? " " + methods.get(item).join(".") : item.name ? " " + item.name : "") + "]";
      if (typeof item === "bigint" || typeof item === "symbol") return String(item);
      if (!item || typeof item !== "object") return item;
      if (apps.has(item)) return "[" + apps.get(item) + "]";
      if (item instanceof Promise) return "[a promise: await it]";
      if (item instanceof Error) return problem(item);
      if (item instanceof Map) item = Object.fromEntries(item);
      else if (item instanceof Set) item = [...item];
      if (within.includes(item)) return "[circular]";
      within.push(item);
      return item;
    };
    const text = JSON.stringify(value, plain, 1);
    const alone = text !== undefined && text.startsWith('"');
    return alone ? JSON.parse(text) : String(text);
  };
  const problem = (error) =>
    error instanceof Error ? (error.name === "Error" ? "" : error.name + ": ") + error.message : "Thrown: " + show(error);

  const log = (...values) => __log(values.map(show).join(" "));
  own("console", { debug: log, error: log, info: log, log, warn: log });
  own("wait", (ms) => __wait(Number(ms) || 0));
  own("help", (about) => {
    const [id, method] = methods.get(about) ?? [];
    if (id) return __help(id, method);
    if (apps.has(about)) return __help(apps.get(about).split(":")[0], null);
    // A program to run code in is no object here.
    if (typeof about === "string") return __help(about, null);
    throw new TypeError("help takes an app or one of its methods, as help(${Object.keys(ids)[0] ?? "app"})");
  });
  own("__cell", (cell) => {
    const n = __n();
    cell()
      .then((value) => value === undefined ? "" : show(value))
      .then((text) => __done(n, true, text), (error) => __done(n, false, problem(error)));
  });
})();`;

const load = async () => {
  const [{ newQuickJSWASMModuleFromVariant }, { default: variant, limits }] =
    await Promise.all([import("quickjs-emscripten-core"), import("#quickjs")]);
  // Each has a module of its own, which is let go of with all it holds.
  return { limits, module: await newQuickJSWASMModuleFromVariant(variant) };
};

// What an app answered, as its value in the code: what it says as data, else
// its words, as data too when they are JSON. An image goes to the bot beside
// what is printed.
export const valueOf = (
  result: CallToolResult,
  images: (part: ReplPart) => void,
): unknown => {
  const words: string[] = [];
  for (const part of result.content ?? [])
    switch (part.type) {
      case "text":
        words.push(part.text);
        break;
      case "image":
        images({ data: part.data, mimeType: part.mimeType, type: "image" });
        break;
      case "resource":
        if ("text" in part.resource) words.push(part.resource.text);
        else words.push(`[a file: ${part.resource.uri}]`);
        break;
      case "resource_link":
        words.push(`[${part.name}: ${part.uri}]`);
        break;
      default:
        words.push(`[${part.type}]`);
    }
  const text = words.join("\n");
  if (result.isError) throw new Error(text || "It failed and didn't say why.");
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (/^\s*[[{]/.test(text))
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // Words that only begin as JSON does.
    }
  return text;
};

type Cell = {
  text: string;
  images: ReplPart[];
  done: (ok: boolean, text: string) => void;
};

export class Repl {
  private vm: { context: QuickJSContext; runtime: QuickJSRuntime } | null =
    null;
  private closed = false;
  // When the code must have waited for something, and how often it was asked
  // since it last did.
  private until = 0;
  private asked = 0;
  private cell: Cell | null = null;
  private cells = 0;
  // Why the cell was stopped, its time being up: what is left of it then
  // reaches nothing more.
  private stopped: string | null = null;
  private before: Promise<unknown> = Promise.resolve();
  // What the code waits for now.
  private readonly waits = new Set<AbortController>();

  constructor(private readonly apps: Apps) {}

  // One at a time, each once those before it are done.
  run(code: string, ms: number, signal?: AbortSignal): Promise<ReplResult> {
    const done = this.before.then(() => this.one(code, ms, signal));
    this.before = done.catch(() => {});
    return done;
  }

  private async one(
    code: string,
    ms: number,
    signal?: AbortSignal,
  ): Promise<ReplResult> {
    const cell = { images: [] as ReplPart[], text: "" };
    const said = (ok: boolean, text: string): ReplResult => {
      const whole = `${cell.text}${text}`;
      const shown =
        whole.length > textLimit
          ? `${whole.slice(0, textLimit)}\n… (the first ${textLimit} of ${whole.length} characters: keep it in a variable and print the part you need)`
          : whole;
      return {
        content: [
          { text: shown || "(no output)", type: "text" },
          ...cell.images.slice(0, imageLimit),
        ],
        isError: !ok,
      };
    };
    let script: string;
    try {
      script = scriptOf(code, Object.keys(this.apps.ids));
    } catch (error) {
      return said(false, String(error));
    }
    const { context } = (this.vm ??= await this.begin());
    signal?.throwIfAborted();
    if (this.closed) throw new Error("The run is over.");
    return new Promise<ReplResult>((settle, fail) => {
      const end = (ok: boolean, text: string) => {
        if (this.cell !== at) return;
        this.cell = null;
        clearTimeout(late);
        signal?.removeEventListener("abort", stop);
        settle(
          said(
            ok,
            !ok && text === "InternalError: interrupted"
              ? (this.stopped ??
                  `The code ran for ${burstMs / 1000} seconds without waiting for anything, so it was stopped. Do less at once.`)
              : text,
          ),
        );
      };
      const at: Cell = Object.assign(cell, { done: end });
      this.cell = at;
      this.cells += 1;
      this.stopped = null;
      const stop = () => {
        this.cell = null;
        for (const wait of this.waits) wait.abort(new Error("Stopped."));
        clearTimeout(late);
        fail(signal!.reason);
      };
      signal?.addEventListener("abort", stop, { once: true });
      // What it waits for fails, which it may still make something of; then
      // it is over either way, what it left so far kept.
      let late = setTimeout(() => {
        const why = `The code didn't finish in ${ms / 1000} seconds. What it did before that stands, and its variables are kept.`;
        this.stopped = why;
        for (const wait of this.waits) wait.abort(new Error(why));
        late = setTimeout(() => end(false, why), 500);
      }, ms);
      this.enter(() => {
        const ran = context.evalCode(script, "cell.js");
        if (ran.error) throw ran;
        ran.value.dispose();
      });
    });
  }

  // Runs code there, then what became ready with it.
  private enter(work: () => void) {
    if (!this.vm || this.closed) return;
    const { context, runtime } = this.vm;
    const guarded = (run: () => void) => {
      this.until = Date.now() + burstMs;
      this.asked = 0;
      try {
        run();
      } catch (thrown) {
        const error = (thrown as { error?: unknown }).error;
        const said =
          error && typeof error === "object" && "dispose" in error
            ? context.dump(error as never)
            : thrown;
        const { message = String(said), name = "Error" } = (said ?? {}) as {
          message?: string;
          name?: string;
        };
        this.cell?.done(false, `${name}: ${message}`);
      }
    };
    guarded(work);
    guarded(() => {
      const ran = runtime.executePendingJobs();
      if (ran.error) throw ran;
      ran.dispose();
    });
  }

  private async begin() {
    const { limits, module } = await load();
    const runtime = module.newRuntime();
    runtime.setMemoryLimit(limits.memory);
    runtime.setMaxStackSize(stackLimit);
    runtime.setInterruptHandler(
      () => Date.now() > this.until || (this.asked += 1) > limits.asked,
    );
    const context = runtime.newContext();
    const { apps } = this;
    const give = (
      name: string,
      make: Parameters<QuickJSContext["newFunction"]>[1],
    ) =>
      context
        .newFunction(name, make)
        .consume((made) => context.setProp(context.global, name, made));
    // A promise there of something here, which a cell stopped meanwhile
    // takes back.
    const promise = (work: (signal: AbortSignal) => Promise<string>) => {
      const deferred: QuickJSDeferredPromise = context.newPromise();
      if (this.stopped !== null) {
        context.newError(this.stopped).consume((why) => deferred.reject(why));
        return deferred.handle;
      }
      const abort = new AbortController();
      this.waits.add(abort);
      const settle = (as: "reject" | "resolve", text: string) => {
        if (!this.waits.delete(abort)) return;
        this.enter(() => {
          const value =
            as === "reject" ? context.newError(text) : context.newString(text);
          value.consume((handle) => deferred[as](handle));
        });
      };
      const failed = (error: unknown) =>
        settle(
          "reject",
          error instanceof Error ? error.message : String(error),
        );
      abort.signal.addEventListener("abort", () => failed(abort.signal.reason));
      void Promise.resolve()
        .then(() => work(abort.signal))
        .then((text) => settle("resolve", text), failed);
      return deferred.handle;
    };
    give("__call", (app, method, args) => {
      const [id, name, given] = [app!, method!, args!].map((each) =>
        context.getString(each),
      ) as [string, string, string];
      return promise(async (signal) => {
        const result = await apps.call(
          id,
          name,
          JSON.parse(given) as unknown[],
          signal,
        );
        return JSON.stringify(
          valueOf(result, (image) => this.cell?.images.push(image)) ?? null,
        );
      });
    });
    give("__help", (app, method) => {
      const id = context.getString(app!);
      const name =
        context.typeof(method!) === "string"
          ? context.getString(method!)
          : null;
      return promise(() => apps.help(id, name));
    });
    give("__wait", (ms) => {
      const time = context.getNumber(ms!);
      return promise(
        (signal) =>
          new Promise((done) => {
            const timer = setTimeout(() => done(""), time);
            signal.addEventListener("abort", () => clearTimeout(timer));
          }),
      );
    });
    give("__log", (text) => {
      const { cell } = this;
      // Enough that the end of it is seen to be cut.
      if (cell && cell.text.length <= textLimit)
        cell.text += `${context.getString(text!)}\n`;
    });
    give("__n", () => context.newNumber(this.cells));
    give("__done", (n, ok, text) => {
      if (context.getNumber(n!) !== this.cells) return;
      this.cell?.done(context.dump(ok!) as boolean, context.getString(text!));
    });
    this.until = Date.now() + 10_000;
    this.asked = 0;
    context.unwrapResult(context.evalCode(bootstrap(apps.ids))).dispose();
    return { context, runtime };
  }

  // Ends it, what it waits for included.
  close() {
    this.closed = true;
    const waits = [...this.waits];
    this.waits.clear();
    for (const wait of waits) wait.abort(new Error("The run is over."));
    // It goes whole, with its module: QuickJS refuses to end one in the
    // middle of something.
    this.vm = null;
  }
}
