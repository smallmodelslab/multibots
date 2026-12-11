import type { Bot } from "@wrkrsh/multibots-runtime";
import { BotAvatar } from "../bots/BotAvatar";

// Where each of a group's bots is in its avatar, by how many it shows: how
// far from its left and top, and how large, of its width.
const places: [left: number, top: number, size: number][][] = [
  [],
  [[0, 0, 1]],
  [
    [0, 0, 0.64],
    [0.36, 0.36, 0.64],
  ],
  [
    [0.24, 0, 0.52],
    [0, 0.46, 0.52],
    [0.48, 0.46, 0.52],
  ],
  [
    [0, 0, 0.5],
    [0.5, 0, 0.5],
    [0, 0.5, 0.5],
    [0.5, 0.5, 0.5],
  ],
];

// A group's avatar: its first bots, gathered in the space of one.
export const GroupAvatar = ({ bots, size }: { bots: Bot[]; size: number }) => {
  const shown = bots.slice(0, places.length - 1);
  return (
    <span
      aria-hidden="true"
      className="group-avatar"
      style={{ height: size, width: size }}
    >
      {shown.map((bot, index) => {
        const [left, top, share] = places[shown.length]![index]!;
        return (
          <span key={bot.id} style={{ left: left * size, top: top * size }}>
            <BotAvatar bot={bot} size={share * size} />
          </span>
        );
      })}
    </span>
  );
};
