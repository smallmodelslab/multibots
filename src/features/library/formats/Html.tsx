import type { ViewProps } from "./file";

/** A page runs as itself, scripts and all, in a frame that can reach neither
    the window nor the page's neighbours. */
export default function Html({ file, onReady }: ViewProps) {
  return (
    <iframe
      className="preview-frame"
      onLoad={onReady}
      sandbox="allow-scripts"
      src={file.url}
      title={file.name}
    />
  );
}
