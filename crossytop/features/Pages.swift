import WebKit

// Only the outer document can ask the native UI for confirmation. The
// bot's frame has an opaque origin, no network and no access to this world.
private struct ReportDocument: NSViewRepresentable {
  let html: String
  let request: (Row) -> Void

  final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    let request: (Row) -> Void
    init(_ request: @escaping (Row) -> Void) { self.request = request }

    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      decisionHandler(
        action.request.url?.scheme == "about" && action.navigationType == .other ? .allow : .cancel)
    }

    func userContentController(
      _ controller: WKUserContentController, didReceive message: WKScriptMessage
    ) {
      guard message.frameInfo.isMainFrame, let body = message.body as? Row else { return }
      request(body)
    }
  }

  func makeCoordinator() -> Coordinator { Coordinator(request) }

  func makeNSView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.add(
      context.coordinator, contentWorld: .defaultClient, name: "confirm")
    let script = """
      const frame = document.querySelector("iframe");
      addEventListener("message", event => {
        if (!event.isTrusted || event.source !== frame.contentWindow || document.activeElement !== frame ||
            !navigator.userActivation?.isActive) return;
        const {type, url, routine} = event.data || {};
        const value = type === "open" ? url : type === "run" ? routine : null;
        if (typeof value === "string" && value.length > 0 && value.length <= 2000)
          window.webkit.messageHandlers.confirm.postMessage({type, value});
      });
      """
    config.userContentController.addUserScript(
      WKUserScript(
        source: script, injectionTime: .atDocumentEnd,
        forMainFrameOnly: true, in: .defaultClient))
    let web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = context.coordinator
    let escaped = html.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(
      of: "\"", with: "&quot;"
    )
    .replacingOccurrences(of: "<", with: "&lt;")
    web.loadHTMLString(
      """
      <!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'">
      <style>iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style>
      <iframe sandbox="allow-scripts" srcdoc="\(escaped)"></iframe>
      """, baseURL: nil)
    return web
  }

  func updateNSView(_ view: WKWebView, context: Context) {}
}

struct Report: View {
  let item: Row
  @ObservedObject var store = app.store
  @State private var html = ""
  @State private var title = ""
  @State private var savedTitle = ""
  @State private var link = ""
  @State private var current = true
  @State private var busy = false
  @State private var confirm: Request?
  private var bot: String { item.str("botId") }

  private enum Request {
    case share, delete
    case open(URL)
    case run(String, String)
    var prompt: String {
      switch self {
      case .share: "Anyone with this link can see the page and future changes."
      case .delete: "Delete this page and stop sharing it? This can’t be undone."
      case .open(let url): "Open this link?\n\(url.absoluteString)"
      case .run(_, let title): "Run “\(title)” now?"
      }
    }
  }

  var body: some View {
    VStack(spacing: 12) {
      HStack {
        TextField("Title", text: $title).onSubmit { rename() }
        if title != savedTitle {
          Button("Save Title") { rename() }
            .disabled(
              title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              reason: "Enter a page title."
            )
            .help("Enter a title to save")
        }
        Button {
          load()
        } label: {
          Label("Refresh", systemImage: "arrow.clockwise")
        }
        .labelStyle(.iconOnly).help("Refresh")
        if link.isEmpty {
          Button("Share…") { confirm = .share }
        } else {
          Button("Stop Sharing") { change("unshare", item.uid) }
        }
        Button(role: .destructive) {
          confirm = .delete
        } label: {
          Label("Delete Page", systemImage: "trash").labelStyle(.iconOnly)
        }.help("Delete Page…")
        Button("Done") { store.dialog = nil }.keyboardShortcut(.cancelAction)
      }
      if !link.isEmpty {
        HStack {
          Text(link).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
          if !current {
            Label("Shared copy is out of date", systemImage: "exclamationmark.triangle")
          }
          Spacer()
          Button("Copy Link") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(link, forType: .string)
          }
        }
      }
      if !html.isEmpty {
        ReportDocument(html: html, request: ask).id(html)
      } else if busy {
        ProgressView().frame(maxHeight: .infinity)
      } else {
        Button("Try Again") { load() }.frame(maxHeight: .infinity)
      }
    }
    .padding().frame(width: 760, height: 540)
    .disabled(busy, reason: "Updating page…")
    .onAppear {
      title = item.str("title")
      load()
    }
    .confirmationDialog(
      confirm?.prompt ?? "",
      isPresented: Binding(
        get: { confirm != nil }, set: { if !$0 { confirm = nil } }
      ), titleVisibility: .visible, presenting: confirm
    ) { action in
      switch action {
      case .share: Button("Share Page") { change("share", item.uid) }
      case .delete: Button("Delete Page", role: .destructive) { change("delete", item.uid) }
      case .run(let id, _):
        Button("Run Routine") { change("run", ["page": item.uid, "routine": id]) }
      case .open(let url):
        Button("Open Link") {
          if !NSWorkspace.shared.open(url) {
            store.show(CrossyChannel.Failure("Couldn’t open \(url.absoluteString)."))
          }
        }
      }
      Button("Cancel", role: .cancel) {}
    }
  }

  private func ask(_ body: Row) {
    guard confirm == nil, !busy, store.dialog?.kind == "page", store.dialog?.item.uid == item.uid
    else { return }
    let value = body.str("value")
    if body.str("type") == "open", let url = URL(string: value),
      ["http", "https", "mailto"].contains(url.scheme)
    {
      confirm = .open(url)
    } else if body.str("type") == "run" {
      guard store.selected == bot,
        let routine = store.detail.rows("routines").first(where: { $0.uid == value })
      else {
        store.show(
          CrossyChannel.Failure("This page refers to a routine that is no longer available."))
        return
      }
      confirm = .run(value, routine.str("title"))
    }
  }

  private func rename() {
    let value = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if !value.isEmpty && value != savedTitle {
      change("rename", ["page": item.uid, "title": value])
    }
  }
  private func change(_ method: String, _ input: Any) {
    guard !busy else { return }
    busy = true
    store.perform {
      defer { busy = false }
      try await store.feature("pages", method, input, bot: bot)
      if method == "delete" {
        if store.dialog?.kind == "page" && store.dialog?.item.uid == item.uid { store.dialog = nil }
      } else {
        try await refresh()
      }
    }
  }
  private func load() {
    busy = true
    store.perform {
      defer { busy = false }
      try await refresh()
    }
  }
  private func refresh() async throws {
    let pages = try await store.feature("pages", "list", bot: bot) as? [Row]
    guard let page = pages?.first(where: { $0.uid == item.uid }) else {
      throw CrossyChannel.Failure("The page “\(item.str("title"))” is no longer in this library.")
    }
    title = page.str("title")
    savedTitle = title
    link = page.row("shared").str("url")
    current = page.row("shared").flag("current")
    guard let contents = try await store.feature("pages", "frame", item.uid, bot: bot) as? String,
      !contents.isEmpty
    else { throw CrossyChannel.Failure("The runtime returned an empty page for “\(title)”.") }
    html = contents
  }
}
