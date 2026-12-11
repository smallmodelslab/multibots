import { openPane } from "./open";

// Opens Settings at one of its sections or rows from anywhere in the window,
// by its element's id; a section's is `settings-` and its title
// (./settings/SettingsSection.tsx).

// What is sought comes once its section has loaded, or never, such as a row
// gone since; seeking another ends the one before.
const patienceMs = 5000;
let stopSeeking = () => {};

export const openSettings = (id: string) => {
  stopSeeking();
  openPane("settings");
  const seek = () => {
    const found = document.getElementById(id);
    if (!found) return;
    stopSeeking();
    found.scrollIntoView({ block: "start" });
    // A quick light that fades, so it is found at a glance.
    found.animate(
      [
        { background: "color-mix(in srgb, var(--focus) 16%, transparent)" },
        { background: "transparent" },
      ],
      { duration: 1400, easing: "ease-out" },
    );
  };
  const drawn = new MutationObserver(seek);
  const timer = setTimeout(() => stopSeeking(), patienceMs);
  stopSeeking = () => {
    drawn.disconnect();
    clearTimeout(timer);
  };
  drawn.observe(document.body, { childList: true, subtree: true });
  seek();
};
