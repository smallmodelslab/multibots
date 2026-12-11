import type { Leak, Template } from "../../shared/features/templates";

// What a template may hold that its user would not put in a public document: a
// key or password, an address only they reach, or someone's contact details. It
// says where to look, and misses what looks like nothing in particular.

// `show` is how much of a match to show: a secret's first and last few
// characters, anything else whole.
const secret = (text: string) =>
  text.length > 12 ? `${text.slice(0, 5)}…${text.slice(-3)}` : "•••";
const whole = (text: string) =>
  text.length > 80 ? `${text.slice(0, 79)}…` : text;

const kinds: { what: string; find: RegExp; show: (text: string) => string }[] =
  [
    {
      // Those of OpenAI, Anthropic, Stripe, GitHub, GitLab, Slack, AWS,
      // Google, npm, Hugging Face, SendGrid, Linear and Notion.
      find: /\b(?:sk|pk|rk|whsec)[-_][A-Za-z0-9_-]{12,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}|\bxox[a-z]-[\w-]{10,}|\bxapp-[\w-]{10,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{30,}|\bya29\.[\w-]{20,}|\bnpm_[A-Za-z0-9]{30,}|\bhf_[A-Za-z0-9]{20,}|\bSG\.[\w-]{16,}\.[\w-]{16,}|\blin_(?:api|oauth)_\w{20,}|\bntn_\w{20,}/g,
      show: secret,
      what: "An API key",
    },
    {
      find: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
      show: whole,
      what: "A private key",
    },
    {
      find: /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g,
      show: secret,
      what: "A sign-in token",
    },
    {
      // An address that signs whoever has it in, such as a database's.
      find: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@[^\s"'<>)]+/gi,
      show: (text) => whole(text.replace(/:[^:/@]+@/, ":•••@")),
      what: "An address with a password in it",
    },
    {
      find: /\bhttps:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)|(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks|hooks\.zapier\.com|api\.telegram\.org\/bot)[^\s"'<>)]+/gi,
      show: whole,
      what: "A webhook anyone who has it can call",
    },
    {
      // "password: hunter2", "the API key is abc123", "Authorization: Bearer …".
      // What names one without saying it, as "your password", is none.
      // As an environment or JSON has them too, quoted or in bold.
      find: /(?<![A-Za-z0-9])(?:password|passwd|passcode|passphrase|pwd|secret|token|api[ _-]?key|access[ _-]?key|bearer)\b(?:\s+(?:is|are)\s+|["'`*_]*\s*[:=]["'`*_]*\s*(?:bearer\s+)?|\s+(?=\S*\d)(?=\S{16}))["'`*_]*(?!(?:in|on|at|the|your|my|a|an|not|from|with|kept|stored|saved|required|needed)\b)[^\s"'`,;*]{4,}/gi,
      // All but the value, which is one word.
      show: (text) =>
        `${/^.*\s["'`*_]*|^.*?[:=]["'`*_]*/s.exec(text)?.[0] ?? ""}•••`,
      what: "A password or key",
    },
    {
      find: /\bhttps?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|[\w.-]+\.(?:local|internal|intranet|corp|lan|home\.arpa|ts\.net))\b[^\s"'<>)]*/gi,
      show: whole,
      what: "An address on your own network",
    },
    {
      find: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g,
      show: whole,
      what: "An email address",
    },
    {
      find: /(?<![\w./-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\) ?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w/-])|(?<![\w./-])\+\d{9,14}\b/g,
      show: whole,
      what: "A phone number",
    },
    {
      // As a bot brought over from Grok Bot before bots had memories has it.
      find: /^What you know of the user:/gm,
      show: whole,
      what: "What the bot knows about you",
    },
  ];

// What one text holds, each thing once: what an earlier kind found is not
// looked at again, so a key in an address is not also an email address.
const inText = (text: string, where: string): Leak[] => {
  const found = new Map<string, Leak>();
  let left = text;
  for (const { find, show, what } of kinds)
    left = left.replace(find, (match) => {
      const excerpt = show(match);
      found.set(`${what} ${match}`, { excerpt, what, where });
      return "\n";
    });
  return [...found.values()];
};

export const leaksIn = ({ instructions, name, routines, skills }: Template) => [
  ...inText(name, "its name"),
  ...inText(instructions, "its instructions"),
  ...routines.flatMap((routine) =>
    inText(
      // With what starts it: a page's address, or a customer's name.
      `${routine.title}\n${routine.instructions}\n${JSON.stringify(routine.triggers)}`,
      `the routine “${routine.title}”`,
    ),
  ),
  ...skills.flatMap((skill) =>
    inText(
      `${skill.name}\n${skill.description}\n${skill.content}`,
      `the skill “${skill.name}”`,
    ),
  ),
];
