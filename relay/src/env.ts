import type { Cloud } from "./cloud";
import type { Hook } from "./hook";
import type { Page } from "./pages";
import type { Team } from "./team";
import type { Template } from "./template";

export type Env = {
  HOOKS: DurableObjectNamespace<Hook>;
  CLOUDS: DurableObjectNamespace<Cloud>;
  PAGES: DurableObjectNamespace<Page>;
  TEAMS: DurableObjectNamespace<Team>;
  TEMPLATES: DurableObjectNamespace<Template>;
  // Listens, shares and deletes a minute from one address, which bounds how
  // fast it makes webhooks and wakes their objects to forget them; turning
  // clouds on; sharing pages; and making and joining team bots.
  COMPUTERS: RateLimit;
  // Requests a minute to one webhook, refused before its object wakes.
  POSTS: RateLimit;
  // Anthropic's API.
  ANTHROPIC_URL: string;
  // Secrets, each missing until Multibots Cloud is set up: the invites, with
  // spaces or commas between; the key that seals what clouds and team bots
  // keep, 32 bytes in hex; and E2B's API key, whose sandboxes run their
  // shells.
  CLOUD_INVITES?: string;
  CLOUD_KEY?: string;
  E2B_API_KEY?: string;
};
