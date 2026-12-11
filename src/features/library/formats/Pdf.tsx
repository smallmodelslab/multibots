// The viewer takes the library from the global this import sets.
import {
  AnnotationEditorType,
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  PasswordException,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  EventBus,
  LinkTarget,
  PDFLinkService,
  PDFViewer,
} from "pdfjs-dist/web/pdf_viewer.mjs";

import { locked, Unreadable } from "./bytes";
import type { ViewProps } from "./file";
import {
  clampScale,
  fitting,
  listenToZoom,
  Pages,
  type Open,
  type Zoom,
} from "./zoom";

GlobalWorkerOptions.workerSrc = worker;

// What a PDF may lean on rather than carry: the standard fonts, the maps of
// Asian character codes, and the decoders of scanned pages.
const assets = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>(
      [
        "../../../../node_modules/pdfjs-dist/cmaps/*.bcmap",
        "../../../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}",
        "../../../../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm",
      ],
      { eager: true, import: "default", query: "?url&no-inline" },
    ),
  ).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1), url]),
);

class Assets {
  async fetch({ filename }: { filename: string }) {
    const url = assets[filename];
    if (!url) throw new Error(`No ${filename}`);
    // fetch() doesn't read file://, where the window is loaded from.
    return new Promise<Uint8Array>((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("GET", url);
      request.responseType = "arraybuffer";
      request.onload = () =>
        request.response
          ? resolve(new Uint8Array(request.response as ArrayBuffer))
          : reject(new Error(`Can't load ${filename}`));
      request.onerror = () => reject(new Error(`Can't load ${filename}`));
      request.send();
    });
  }
}

const open: Open = async (bytes, host, onZoom, signal) => {
  const loading = getDocument({
    BinaryDataFactory: Assets,
    data: bytes,
    useWorkerFetch: false,
  });
  signal.addEventListener("abort", () => void loading.destroy());
  const pdf = await loading.promise.catch((error) => {
    throw error instanceof PasswordException ? new Unreadable(locked) : error;
  });
  signal.throwIfAborted();

  const container = document.createElement("div");
  container.className = "preview-scroll preview-pdf";
  container.tabIndex = 0;
  const pages = document.createElement("div");
  pages.className = "pdfViewer";
  container.append(pages);
  host.append(container);
  signal.addEventListener("abort", () => container.remove());

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({
    eventBus,
    externalLinkTarget: LinkTarget.BLANK,
    ignoreDestinationZoom: true,
  });
  const viewer = new PDFViewer({
    abortSignal: signal,
    annotationEditorMode: AnnotationEditorType.DISABLE,
    // Links, and forms as they were filled in.
    annotationMode: AnnotationMode.ENABLE,
    container,
    eventBus,
    linkService,
    removePageBorders: true,
  } as ConstructorParameters<typeof PDFViewer>[0]);
  linkService.setViewer(viewer);

  // The viewer rounds to whole percents, which would lose a slow pinch.
  let scale = 1;
  let fits = true;
  const fit = () => {
    fits = true;
    const { width } = viewer.getPageView(0).viewport;
    scale = fitting(container, width / viewer.currentScale);
    viewer.currentScale = scale;
  };
  const zoom: Zoom = {
    by: (factor, at) => {
      fits = false;
      scale = clampScale(scale * factor);
      viewer.updateScale({
        // Pages stretch while the fingers move, and are drawn once they rest.
        drawingDelay: 200,
        origin: at && [at.x, at.y],
        scaleFactor: scale / viewer.currentScale,
      });
    },
    fit,
  };
  eventBus.on("scalechanging", ({ scale }: { scale: number }) =>
    onZoom(Math.round(scale * 100)),
  );
  const started = new Promise((resolve) =>
    eventBus.on("pagesinit", resolve, { once: true }),
  );
  viewer.setDocument(pdf);
  linkService.setDocument(pdf);
  await started;
  signal.throwIfAborted();
  fit();

  const observer = new ResizeObserver(() => fits && fit());
  observer.observe(container);
  signal.addEventListener("abort", () => observer.disconnect());
  listenToZoom(container, zoom, signal);
  await viewer.onePageRendered;
  return zoom;
};

export default function Pdf(props: ViewProps) {
  return <Pages open={open} view={props} />;
}
