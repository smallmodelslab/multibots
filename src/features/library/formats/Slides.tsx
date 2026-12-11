import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from "@aiden0z/pptx-renderer";

import { refuseLocked } from "./bytes";
import type { ViewProps } from "./file";
import { Pages, zoomable, type Open } from "./zoom";

const width = 960;

const open: Open = async (bytes, host, onZoom, signal) => {
  refuseLocked(bytes);
  const scroller = document.createElement("div");
  scroller.className = "preview-scroll preview-slides";
  scroller.tabIndex = 0;
  const page = document.createElement("div");
  page.style.width = `${width}px`;
  const slides = document.createElement("div");
  page.append(slides);
  scroller.append(page);
  host.append(scroller);
  signal.addEventListener("abort", () => scroller.remove());

  // Zoomed first, so the slides scrolled in are told from those that aren't.
  const zoom = zoomable({
    onZoom,
    page,
    scroller,
    signal,
    width,
  });
  const viewer = await PptxViewer.open(bytes, slides, {
    externalMedia: "block",
    lazyMedia: true,
    lazySlides: true,
    listOptions: { initialSlides: 3, windowed: true },
    pdfjs: false,
    scrollContainer: scroller,
    signal,
    zipLimits: RECOMMENDED_ZIP_LIMITS,
  });
  signal.addEventListener("abort", () => viewer.destroy());
  if (signal.aborted) viewer.destroy();
  return zoom;
};

export default function Slides(props: ViewProps) {
  return <Pages open={open} view={props} />;
}
