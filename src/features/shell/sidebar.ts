import { cell, rememberedCell } from "../cell";

// What of the sidebar is opened from elsewhere in the window.

// What the bots are searched for, in the field at its top; null while that
// is closed.
export const botSearch = cell<string | null>(null);
// The new bot's wizard is open.
export const makingBot = cell(false);
// It shows the bots' avatars alone.
export const compactSidebar = rememberedCell("multibots.compactSidebar", false);
