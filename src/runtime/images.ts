import { extname } from "node:path";

// The images a model is shown.
export const imageTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
// The type of a file that came with none, for an image a model is to see;
// none for any other.
export const imageTypeOf = (path: string) => {
  const extension = extname(path).slice(1).toLowerCase();
  const type = `image/${extension === "jpg" ? "jpeg" : extension}`;
  return imageTypes.has(type) ? type : "";
};
