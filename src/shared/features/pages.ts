// What a bot's pages are to a window: reports, dashboards and trackers it
// made, which stay in its library and which it keeps editing in place.

export type PageInfo = {
  id: string;
  title: string;
  // When what it shows changed last, and when its layout did: a window that
  // shows it takes new numbers in place, and a new layout by showing it anew.
  at: number;
  layoutAt: number;
  // The link anyone opens it by, and whether it shows the page as it is now:
  // not while the relay couldn't be reached to take a change.
  shared: { url: string; current: boolean } | null;
};

export type PagesCommands = {
  list: { input: null; result: PageInfo[] };
  // A page as a document for its frame, by its id (src/main/frames.ts).
  frame: { input: string; result: string };
  // Its numbers, as JSON, for a frame that already shows it.
  data: { input: string; result: PageData };
  rename: { input: { page: string; title: string }; result: null };
  // Anyone with the link it answers opens the page as it is now, and as each
  // change leaves it, until it is no longer shared, when the link is dead.
  share: { input: string; result: string };
  unshare: { input: string; result: null };
  // Deleted, it is no longer shared either.
  delete: { input: string; result: null };
  // A button on it runs one of the bot's routines, the user having said so.
  run: { input: { page: string; routine: string }; result: null };
};

export type PageData = { [name: string]: unknown };

// What a page's card holds: which it is, and its title as it was then.
export type PageCard = { page: string; title: string };

// A part of a page the user picked to comment on: where it is (a CSS path),
// what it is called, how its HTML starts, the words picked in it, if any, and
// where it shows in the frame.
export type Picked = {
  path: string;
  name: string;
  html: string;
  words: string;
  at: { left: number; top: number; width: number; height: number };
};

// What a page's frame says to what shows it, which takes it as from the bot,
// not from the user.
export type FromPage =
  | { type: "ready" }
  // One of its buttons was pressed, which runs this routine.
  | { type: "run"; routine: string }
  // One of its links was, to this address.
  | { type: "open"; url: string }
  | { type: "picked"; picked: Picked }
  | { type: "scrolled"; top: number }
  // A key that is the window's: "escape", or "comment" for its shortcut.
  | { type: "key"; key: "escape" | "comment" };

// What it is told.
export type ToPage =
  | { type: "data"; data: PageData }
  // Whether a click picks a part to comment on, and the parts commented on.
  | { type: "commenting"; on: boolean; marked: string[] }
  | { type: "scroll"; top: number }
  | { type: "print" };
