import { lazy } from "react";

import type { WindowFeature } from "../feature";

// The vault in the window: the forms and secret cards bots show, and what it
// holds, in Settings (src/runtime/features/vault.ts).
export const vaultWindow: WindowFeature = {
  name: "vault",
  cards: {
    form: lazy(() =>
      import("./cards").then(({ FormCard }) => ({ default: FormCard })),
    ),
    secret: lazy(() =>
      import("./cards").then(({ SecretCard }) => ({ default: SecretCard })),
    ),
  },
  settings: lazy(() => import("./VaultSettings")),
};
