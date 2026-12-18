import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { tailscaleStatus } from "./peers";

test(
  "a broken Tailscale wrapper falls back to the Mac app in CLI mode",
  {
    skip: process.platform !== "darwin",
  },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "multibots-tailscale-"));
    try {
      const wrapper = join(dir, "tailscale-wrapper");
      const app = join(dir, "Tailscale");
      await writeFile(wrapper, "#!/bin/sh\necho 'CLI unavailable'\nexit 1\n", {
        mode: 0o755,
      });
      await writeFile(
        app,
        `#!/bin/sh
[ "$TAILSCALE_BE_CLI" = 1 ] && [ "$*" = "status --json" ] || exit 1
echo '{"BackendState":"Running"}'
`,
        { mode: 0o755 },
      );
      assert.deepEqual(await tailscaleStatus([wrapper, app]), {
        BackendState: "Running",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
