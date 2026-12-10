import type { Cloud } from "./cloud";
import type { Hook } from "./hook";

export type Env = {
  HOOKS: DurableObjectNamespace<Hook>;
  CLOUDS: DurableObjectNamespace<Cloud>;
  // Listens and deletes a minute from one address, which bounds how fast it
  // makes webhooks and wakes their objects to forget them; and turning clouds
  // on.
  COMPUTERS: RateLimit;
  // Requests a minute to one webhook, refused before its object wakes.
  POSTS: RateLimit;
  // Anthropic's API.
  ANTHROPIC_URL: string;
  // Secrets, each missing until Multibots Cloud is set up: the invites, with
  // spaces or commas between; the key that seals what its clouds keep, 32
  // bytes in hex; and E2B's API key, whose sandboxes run their shells.
  CLOUD_INVITES?: string;
  CLOUD_KEY?: string;
  E2B_API_KEY?: string;
};
