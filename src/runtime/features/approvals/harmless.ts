import type { Action } from "../../features";

// What is so plainly harmless that no review is spent on it. Anything these
// aren't sure of is reviewed, so they know few programs and forms, and grow
// only by what can do nothing but look.

// "own" touches only what is the bot's and the user's between them; "looks"
// only reads, which a rule of theirs may be about; null is for a review to
// say.
export type Harmless = "own" | "looks" | null;

// Programs that only print, whatever they are given. Not printf or test,
// whose arguments a shell may run; nor git, which runs what a repository's
// own settings name.
const prints = new Set(
  "basename cal cat cd cksum cmp comm cut df diff dirname du echo egrep expr false fgrep fold free grep head id ls md5 md5sum nl nproc od paste pwd readlink realpath rev seq sha1sum sha256sum shasum sleep stat strings sw_vers tail tr true type uname uptime wc which whoami".split(
    " ",
  ),
);
// Programs that only print but with these arguments, which write, set, run
// something else or show what others were started with.
const printsBut: { [program: string]: RegExp } = {
  date: /^(?:-[a-zA-Z]*[sf]|--[^r]|\d)/,
  file: /^(?:-[a-zA-Z]*C|--c)/,
  find: /^-(?:delete|exec|ok|f)/,
  hostname: /^(?:[^-]|-[a-zA-Z]*F|--f)/,
  jq: /\benv\b|\$ENV/,
  ps: /^[a-z]*e|^-[a-zA-Z]*E/,
  rg: /^(?:--pre|--hostname-bin)/,
  sort: /^(?:-[a-zA-Z]*[oT]|--(?:c|f|o|t))/,
  tree: /^-[a-zA-Z]*[oR]/,
  uniq: /^[^-]/,
};
// What signs in, or is kept from view: its reading is never plain.
const secret =
  /(?:^|[/\s=:])\.(?:aws|azure|config|docker|env|git-credentials|gnupg|kube|multibots|netrc|npmrc|password|pgpass|pypirc|ssh)|secret|credential|passw|token|keychain|cookie|history|multibots|id_(?:dsa|ecdsa|ed25519|rsa)|\.(?:key|kdbx|p12|p8|pem|sealed)\b|\/proc\/|\/dev\/|\/etc\/(?:shadow|sudoers)|\/library\//i;
// A hidden file or folder, such as ~/.zshrc, but for . and .. themselves.
const hidden = /(?:^|[/=:,@])\.(?!\.?(?:\/|$))/;

// A command's words, by the commands it is made of; null when it holds
// anything but plain words, quoted or not, joined by | ; && || and new lines,
// such as a redirection, a substitution or a variable. A word that may stand
// for files named as an argument is, such as *, begins with a null.
const parts = (text: string): string[][] | null => {
  const all: string[][] = [[]];
  let word: string | null = null;
  const end = () => {
    if (word !== null) all.at(-1)!.push(word);
    word = null;
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    // Errors dropped, or shown with the rest, write nothing.
    const dropped =
      word === null && /^2>(?:\/dev\/null|&1)(?=[\s;|]|$)/.exec(text.slice(at));
    if (dropped) at += dropped[0].length - 1;
    else if (char === "'" || char === '"') {
      const close = text.indexOf(char, at + 1);
      if (close < 0) return null;
      const inside = text.slice(at + 1, close);
      if (char === '"' && /[$`\\!]/.test(inside)) return null;
      word = (word ?? "") + inside;
      at = close;
    } else if (char === "|" || char === ";" || char === "\n") {
      end();
      if (char === "|" && text[at + 1] === "|") at += 1;
      all.push([]);
    } else if (char === "&") {
      if (text[at + 1] !== "&") return null;
      end();
      at += 1;
      all.push([]);
    } else if (char === " " || char === "\t") end();
    else if (/[*?]/.test(char) && (!word || word.startsWith("-")))
      word = `\0${word ?? ""}${char}`;
    else if (/[\w./,:@%+*?=^~-]/.test(char)) word = (word ?? "") + char;
    else return null;
  }
  end();
  return all.filter((words) => words.length);
};

const looks = ([program, ...args]: string[]): boolean => {
  // Lines of a file, as in `sed -n 1,20p notes.txt`.
  if (program === "sed")
    return (
      args[0] === "-n" &&
      /^\d+(?:,(?:\d+|\$))?p$/.test(args[1] ?? "") &&
      !args.slice(2).some((arg) => arg.startsWith("-"))
    );
  if (args.length === 1 && args[0] === "--version")
    return /^[\w.-]+$/.test(program!);
  const but = printsBut[program!];
  return but
    ? !args.some((arg) => arg.startsWith("\0") || but.test(arg))
    : prints.has(program!);
};

// Reads all the files of a folder, not only those named.
const deep = ([program, ...args]: string[]) =>
  program === "rg" ||
  (/^(?:diff|[ef]?grep)$/.test(program!) &&
    args.some((arg) => /^(?:-[a-zA-Z]*[rRd]|--(?:r|de|di))/.test(arg)));

const shellHarmless = (command: string, folder: string): Harmless => {
  const all = parts(command);
  if (!all?.length || !all.every(looks)) return null;
  const args = all
    .flatMap((words) => words.slice(1))
    .map(
      // Its folder may be named as any other is.
      (arg) => arg.replaceAll(folder, "here"),
    );
  // A pattern may stand for a folder on the way to a hidden file.
  if (
    args.some(
      (arg) => secret.test(arg) || hidden.test(arg) || /[*?].*\//.test(arg),
    )
  )
    return null;
  // Outside its folder, a search through all there is may come on anything.
  const away =
    all.some(
      ([program, to]) =>
        program === "cd" && (to === undefined || to.startsWith("-")),
    ) || args.some((arg) => /(?:^|[=:,])[/~]|\.\./.test(arg));
  return away && all.some(deep) ? null : "looks";
};

// Code of the computer tool that only looks: these calls alone, and what
// they gave printed, with nothing in it that could call anything else.
const screenLooks =
  /^(?:\s*(?:(?:const|let|var)\s+\w+\s*=\s*)?(?:console\.log\()?(?:await\s+)?computer\.(?:apps|find|screenshot|scrollCapture|text|ui|wait)\([\w\s{}:,.'"-]*\)\)?;?|\s*console\.log\((?:JSON\.stringify\()?[\w\s.,[\]'"]*\)?\);?)+\s*$/;

const url = (text: unknown) => {
  try {
    return new URL(String(text));
  } catch {
    return null;
  }
};

const browserHarmless = (
  input: {
    action?: string;
    key?: string;
    submit?: boolean;
    url?: string;
  },
  said: string[],
): Harmless => {
  switch (input.action) {
    case "tabs":
    case "snapshot":
    case "screenshot":
    case "scroll_capture":
    case "back":
    case "close":
      return "own";
    case "press":
      return /^(?:Escape|Tab|Shift\+Tab|Page(?:Up|Down)|Home|End|Arrow(?:Up|Down|Left|Right))$/.test(
        input.key ?? "",
      )
        ? "own"
        : null;
    case "open":
    case "navigate": {
      // An address the user gave, or the front page of a site they named:
      // any other may carry something out, or do something.
      const to = url(input.url);
      if (!to || !/^https?:$/.test(to.protocol) || to.username) return null;
      const site = to.hostname.replace(/^www\./, "");
      const front = to.pathname === "/" && !to.search && !to.hash;
      return said.some((text) =>
        text.split(/[\s<>()"'“”]+/).some(
          (word) =>
            word.replace(/[.,;:!?]+$/, "") === input.url ||
            (front &&
              word
                .toLowerCase()
                .replace(/^https?:\/\//, "")
                .replace(/^www\./, "")
                .replace(/[/.,;:!?]+$/, "") === site),
        ),
      )
        ? "looks"
        : null;
    }
    default:
      return null;
  }
};

// Tools that only write to what the bot and the user share, to the user
// themselves, or what waits for them to press Send.
const own = new Set([
  "COMPOSIO_GET_TOOL_SCHEMAS",
  "COMPOSIO_SEARCH_TOOLS",
  "edit_whiteboard",
  "multiwork_ask_user",
  "multiwork_send_mail_to_user",
  "send_imessage",
  "view_whiteboard",
  "write_recap",
]);

export const harmless = (
  { harmless: plain, input, tool }: Pick<Action, "harmless" | "input" | "tool">,
  // The bot's folder, and what the user wrote to it.
  {
    folder,
    said,
    windows,
  }: { folder: string; said: string[]; windows: boolean },
): Harmless => {
  if (plain || own.has(tool)) return "own";
  if (tool === "read_imessages") return "looks";
  if (
    /^multiwork_(?:mail_(?:accounts|chats?|create_draft|drafts?|folders|message|sync|threads?)|multifactory_tools|routines)$/.test(
      tool,
    )
  )
    return "looks";
  if (tool === "browser") return browserHarmless(input as object, said);
  if (tool === "shell") {
    const { command, computer } = input as {
      command: string;
      computer?: string;
    };
    // What another computer's shell is isn't known here.
    return windows || computer ? null : shellHarmless(command, folder);
  }
  if (tool === "computer") {
    const { code } = input as { code: string };
    return code.length < 1000 && screenLooks.test(code) ? "looks" : null;
  }
  return null;
};
