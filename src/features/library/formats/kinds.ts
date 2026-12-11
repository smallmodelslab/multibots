export type Format =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "word"
  | "sheet"
  | "slides"
  | "markdown"
  | "text"
  | "html"
  | "email"
  | "notebook";

// By the name's ending. Only what the window can draw is here: an old .doc or
// .ppt, or a .heic photo, isn't.
const endings: Record<Format, string> = {
  image: "png jpg jpeg jfif gif webp avif apng svg bmp ico",
  video: "mp4 m4v webm mov ogv",
  audio: "mp3 wav m4a aac ogg oga opus flac weba",
  pdf: "pdf",
  word: "docx docm dotx dotm",
  sheet: "xlsx xlsm xlsb xltx xls ods csv tsv",
  slides: "pptx pptm ppsx ppsm potx",
  markdown: "md markdown mdx",
  text:
    "txt text log json jsonc json5 jsonl ndjson geojson yaml yml toml ini cfg conf env properties lock xml xsl plist " +
    "js mjs cjs jsx ts mts cts tsx vue svelte astro css scss sass less graphql gql proto " +
    "py pyi rb php java kt kts scala groovy gradle go rs swift m mm c h cc cpp cxx hpp hh cs fs dart lua pl r jl ex exs erl hs ml clj zig nim sol " +
    "sh bash zsh fish ps1 bat cmd sql diff patch tex bib rst adoc org srt vtt ics vcf tf hcl nix cmake mk dockerfile gitignore gitattributes editorconfig npmrc",
  html: "html htm xhtml",
  email: "eml",
  notebook: "ipynb",
};

const byEnding = new Map(
  Object.entries(endings).flatMap(([format, list]) =>
    list.split(" ").map((ending) => [ending, format as Format] as const),
  ),
);

// By its type, for a name that doesn't say.
const byType = new Map<string, Format>([
  ["image/png", "image"],
  ["image/jpeg", "image"],
  ["image/gif", "image"],
  ["image/webp", "image"],
  ["image/avif", "image"],
  ["image/svg+xml", "image"],
  ["image/bmp", "image"],
  ["video/mp4", "video"],
  ["video/webm", "video"],
  ["video/quicktime", "video"],
  ["audio/mpeg", "audio"],
  ["audio/wav", "audio"],
  ["audio/x-wav", "audio"],
  ["audio/mp4", "audio"],
  ["audio/aac", "audio"],
  ["audio/ogg", "audio"],
  ["audio/flac", "audio"],
  ["audio/webm", "audio"],
  ["application/pdf", "pdf"],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "word",
  ],
  [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "sheet",
  ],
  ["application/vnd.ms-excel", "sheet"],
  ["application/vnd.oasis.opendocument.spreadsheet", "sheet"],
  ["text/csv", "sheet"],
  ["text/tab-separated-values", "sheet"],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "slides",
  ],
  ["text/markdown", "markdown"],
  ["text/html", "html"],
  ["message/rfc822", "email"],
  ["application/x-ipynb+json", "notebook"],
  ["application/json", "text"],
  ["application/yaml", "text"],
  ["application/x-yaml", "text"],
  ["application/xml", "text"],
  ["application/javascript", "text"],
  ["application/x-sh", "text"],
]);

// Plain text under a name with no ending.
const bareText = /^(dockerfile|makefile|license|readme|changelog|procfile)$/;

/** How a file is previewed; null when it can't be. */
export function formatOf(name: string, type?: string): Format | null {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ending = dot < 0 ? "" : lower.slice(dot + 1);
  const mime = type?.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    byEnding.get(ending) ??
    byType.get(mime) ??
    (mime.startsWith("text/") || bareText.test(lower) ? "text" : null)
  );
}
