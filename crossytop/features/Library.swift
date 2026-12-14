struct BotLibrary: View {
  let bot: Row
  @ObservedObject var store = app.store
  private var library: InspectorItems { store.inspectorItems[bot.uid] ?? InspectorItems() }
  private var pages: [Row] { library.pages }
  private var pins: [String] { library.pins }
  @State private var loading = true

  private var canPin: Bool { store.largeFiles(bot.uid) }
  private var local: Bool {
    store.hosts.contains { $0.uid == bot.str("server") && $0.flag("self") }
  }

  private struct Entry: Identifiable {
    let id, name, info, image: String
    let date: Int
    let open: () -> Void
  }

  private var entries: [Entry] {
    let files = store.detail.rows("libraryFiles").map { file in
      let path = file.selfPath
      let size = ByteCountFormatter.string(
        fromByteCount: Int64(file.num("size")), countStyle: .file)
      return Entry(
        id: "file:" + path, name: (path as NSString).lastPathComponent,
        info: size, image: "doc", date: file.num("modifiedAt")
      ) {
        store.saveFile(bot.uid, path)
      }
    }
    let links = store.detail.rows("links").compactMap { link -> Entry? in
      guard let url = URL(string: link.str("url")), let host = url.host,
        ["https", "http"].contains(url.scheme)
      else { return nil }
      return Entry(
        id: "link:" + link.str("url"), name: link.str("name"),
        info: host, image: "globe", date: link.num("at")
      ) {
        NSWorkspace.shared.open(url)
      }
    }
    return (files + links).sorted { $0.date > $1.date }
  }

  var body: some View {
    let items = entries
    VStack(spacing: 20) {
      if !pages.isEmpty {
        InspectorSection("Pages") {
          ForEach(pages, id: \.uid) { page in
            Button {
              store.dialog = Dialog("page", page.merging(["botId": bot.uid]) { _, new in new })
            } label: {
              HStack {
                Label(page.str("title"), systemImage: "doc.richtext")
                Spacer()
                if !page.row("shared").isEmpty {
                  Image(systemName: "link").foregroundStyle(.secondary).accessibilityLabel("Shared")
                }
              }.contentShape(Rectangle())
            }.buttonStyle(.plain)
          }
        }
      }
      if !items.isEmpty {
        let pinned = items.filter { pins.contains($0.id) }
        let others = items.filter { !pins.contains($0.id) }
        if !pinned.isEmpty { list("Pinned", pinned, pinned: true) }
        if !others.isEmpty { list("Files and Links", others, pinned: false) }
      } else if pages.isEmpty {
        if loading && library.libraryRevision == nil {
          ProgressView().controlSize(.small).padding(.top, 80)
        } else {
          Text("Pages, files, and links from \(store.name(bot)) will appear here.")
            .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 205)
            .padding(.top, 105)
        }
      }
      if local && store.team(bot.uid) == nil {
        Button("Show in Finder") {
          store.perform {
            guard let path = try await store.rpc("localPath", [bot.uid, NSNull()]) as? String,
              NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: path)
            else {
              throw CrossyChannel.Failure("Finder couldn’t open the folder for \(store.name(bot)).")
            }
          }
        }.buttonStyle(.link)
      }
    }.task(id: store.libraryRevision) {
      let revision = store.libraryRevision
      guard library.libraryRevision != revision else { return }
      var updated = library
      var loaded = true
      defer { if !Task.isCancelled { loading = false } }
      let host = store.hosts.first { $0.uid == bot.str("server") }
      if store.team(bot.uid) == nil && host?.strings("can").contains("pages") == true {
        do {
          let result = try await store.feature("pages", "list", bot: bot.uid)
          updated.pages = result as? [Row] ?? []
        } catch {
          loaded = false
          if !Task.isCancelled { store.show(error) }
        }
      }
      if canPin && !Task.isCancelled {
        do {
          let result = try await store.feature("library", "pins", bot: bot.uid)
          updated.pins = result as? [String] ?? []
        } catch {
          loaded = false
          if !Task.isCancelled { store.show(error) }
        }
      }
      if !Task.isCancelled {
        if loaded { updated.libraryRevision = revision }
        store.inspectorItems[bot.uid] = updated
      }
    }
  }

  private func list(_ title: String, _ items: [Entry], pinned: Bool) -> some View {
    InspectorSection(title) {
      ForEach(items) { item in
        Button(action: item.open) {
          HStack {
            Image(systemName: item.image).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 3) {
              Text(item.name).lineLimit(1).truncationMode(.middle)
              Text(item.info).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: item.image == "doc" ? "arrow.down.circle" : "arrow.up.right")
              .foregroundStyle(.secondary)
          }.contentShape(Rectangle())
        }.buttonStyle(.plain).help(item.name)
          .contextMenu {
            if canPin {
              Button(pinned ? "Unpin" : "Pin") {
                store.perform {
                  try await store.feature(
                    "library", "pin", ["id": item.id, "pinned": !pinned], bot: bot.uid)
                  store.inspectorItems[bot.uid]?.pins.removeAll { $0 == item.id }
                  if !pinned { store.inspectorItems[bot.uid]?.pins.insert(item.id, at: 0) }
                }
              }
            }
          }
      }
    }
  }
}
