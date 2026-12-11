import type { Cloud } from "./cloud";
import type { Hook } from "./hook";
import type { Allowance, Mailbox } from "./mailbox";
import type { Page } from "./pages";
import type { Team } from "./team";
import type { Template } from "./template";

export type Env = {
  HOOKS: DurableObjectNamespace<Hook>;
  CLOUDS: DurableObjectNamespace<Cloud>;
  PAGES: DurableObjectNamespace<Page>;
  TEAMS: DurableObjectNamespace<Team>;
  TEMPLATES: DurableObjectNamespace<Template>;
  MAILBOXES: DurableObjectNamespace<Mailbox>;
  ALLOWANCE: DurableObjectNamespace<Allowance>;
  // Listens, shares and deletes a minute from one address, which bounds how
  // fast it makes webhooks and wakes their objects to forget them; turning
  // clouds on; sharing pages; and making and joining team bots.
  COMPUTERS: RateLimit;
  // Requests a minute to one webhook, refused before its object wakes.
  POSTS: RateLimit;
  // Requests a minute about the bots' email from one address.
  MAILS: RateLimit;
  // Anthropic's API.
  ANTHROPIC_URL: string;
  // The domain the bots' email addresses are at, empty until there is one;
  // Resend's API, which receives and sends for it; and how many emails leave
  // it a day, from every address together.
  MAIL_DOMAIN: string;
  MAIL_DAILY: string;
  RESEND_URL: string;
  // Secrets, each missing until Multibots Cloud is set up: the invites, with
  // spaces or commas between; the key that seals what clouds and team bots
  // keep, 32 bytes in hex; and E2B's API key, whose sandboxes run their
  // shells.
  CLOUD_INVITES?: string;
  CLOUD_KEY?: string;
  E2B_API_KEY?: string;
  // The invites, of those, whose users may claim an email address for their
  // bots; nobody may without it.
  MAIL_INVITES?: string;
  // And, until the bots' email is: Resend's API key, with full access, as
  // reading what came needs; and the secret of its webhook to /mail.
  RESEND_API_KEY?: string;
  RESEND_WEBHOOK_SECRET?: string;
};
