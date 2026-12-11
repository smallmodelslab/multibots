// How what a bot made is shown in a frame of its own, in the window and at a
// shared page's address (relay/src/pages.ts): its scripts run, with no
// network, no storage and an origin of nothing's, so they reach neither what
// is around the frame nor anything else. A link in one is for what is around
// it to open, where a script of the frame's own could open one to tell its
// address something. One way out is left, which no browser's policy closes:
// a script may still try to reach another browser (WebRTC), which tells a
// server it names that the page was opened, and from where, and may carry
// what it holds.
export const framePolicy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
export const frameSandbox = "allow-scripts";
