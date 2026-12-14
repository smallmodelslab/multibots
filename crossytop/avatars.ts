import { Resvg } from "@resvg/resvg-js";
import { renderAvatar } from "../src/features/avatars/artwork";
import { hats, glasses } from "../src/features/avatars/appearance";
import { mkdirSync, writeFileSync } from "node:fs";

const dir = process.argv[2]!;
mkdirSync(dir, { recursive: true });
for (let hue = 0; hue < 360; hue += 15)
  for (const hat of hats)
    for (const style of glasses) {
      const svg = renderAvatar(
        { hue, hat, glasses: style },
        {
          gaze: { x: 0, y: 0 },
          openness: 1,
          lift: 0,
          tilt: 0,
          scale: 1,
        },
      );
      writeFileSync(
        dir + "/" + [hue, hat, style].join("-") + ".png",
        new Resvg(svg, {
          font: { loadSystemFonts: false },
          fitTo: { mode: "width", value: 192 },
        })
          .render()
          .asPng(),
      );
    }
