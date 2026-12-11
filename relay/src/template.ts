import { DurableObject } from "cloudflare:workers";

import { renderAvatar } from "../../src/features/avatars/artwork";
import { samplePose } from "../../src/features/avatars/motion";
import {
  startsOf,
  templateSchema,
  type Template as Shared,
} from "../../src/shared/features/templates";
import type { Env } from "./env";

// A bot its user shares as a copy (./index.ts), kept until they turn its link
// off.
export class Template extends DurableObject<Env> {
  // False for what is no template, which changes nothing.
  async put(body: string) {
    let given: unknown;
    try {
      given = JSON.parse(body);
    } catch {
      return false;
    }
    // Only what a template has is kept.
    const read = templateSchema.safeParse(given);
    if (!read.success) return false;
    await this.ctx.storage.put("template", JSON.stringify(read.data));
    return true;
  }

  // The template, and what its page (site/worker.ts) draws of it: the bot's
  // face and what starts each of its routines.
  async read() {
    const kept = await this.ctx.storage.get<string>("template");
    if (kept === undefined) return null;
    const template = JSON.parse(kept) as Shared;
    return JSON.stringify({
      avatar: renderAvatar(template.appearance, samplePose(0)),
      starts: template.routines.map((routine) => startsOf(routine, "UTC")),
      template,
    });
  }

  async forget() {
    await this.ctx.storage.deleteAll();
  }
}
