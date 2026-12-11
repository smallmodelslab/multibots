import { cell } from "../cell";

// The search palette is open.
export const searching = cell(false);
// The bot whose chat is being searched, by id.
export const finding = cell<string | null>(null);
