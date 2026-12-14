struct LiveBoard: View {
  let bot: String
  @ObservedObject var store = app.store
  @State private var elements = [BoardItem]()
  @State private var images = [String: NSImage]()
  @State private var pendingRefresh = false
  @State private var points = [CGPoint]()
  @State private var tool = "freedraw"
  @State private var scale: CGFloat = 1
  @State private var label = ""
  @State private var error = ""
  @State private var saving = false
  private let tools = [
    ("freedraw", "pencil"), ("rectangle", "rectangle"), ("ellipse", "circle"),
    ("diamond", "diamond"), ("line", "line.diagonal"), ("arrow", "arrow.up.right"),
    ("text", "textformat"), ("move", "arrow.up.and.down.and.arrow.left.and.right"),
    ("remove", "eraser"),
  ]

  var body: some View {
    let scene = BoardScene(elements: elements, images: images)
    let area = scene.bounds.insetBy(dx: -24, dy: -24)
      .union(CGRect(x: 0, y: 0, width: 2200, height: 1600))
    let transform = CGAffineTransform(scaleX: scale, y: scale)
      .translatedBy(x: -area.minX, y: -area.minY)
    VStack {
      HStack {
        Picker("Tool", selection: $tool) {
          ForEach(tools, id: \.0) { item in
            Image(systemName: item.1).tag(item.0).help(item.0.capitalized).accessibilityLabel(
              item.0)
          }
        }.pickerStyle(.segmented).labelsHidden()
        if tool == "text" { TextField("Label", text: $label).crossyField() }
        Spacer()
        Button("−") { scale = max(0.25, scale - 0.25) }
        Button("+") { scale = min(3, scale + 0.25) }
      }
      if !error.isEmpty { Text(error).foregroundStyle(.red) }
      ScrollView([.horizontal, .vertical]) {
        Canvas { context, _ in
          context.concatenate(transform)
          scene.draw(in: context)
          if let path = BoardItem.path(tool, points) {
            context.stroke(path, with: .foreground, lineWidth: 2)
          }
        }.frame(width: area.width * scale, height: area.height * scale)
          .contentShape(Rectangle()).gesture(
            DragGesture(minimumDistance: 0)
              .onChanged { event in
                if !saving {
                  points.append(event.location.applying(transform.inverted()))
                }
              }.onEnded { _ in finish() })
      }.background(Color(nsColor: .textBackgroundColor))
    }.task { await update(nil) }.onChange(of: store.boardRevision) { _ in
      if saving { pendingRefresh = true } else { Task { await update(nil) } }
    }
  }

  func finish() {
    defer { points = [] }
    guard !saving, let a = points.first, let b = points.last else { return }
    let rect = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y).standardized
    var shape: [String: Any] = ["type": tool]
    var edit: [String: Any]
    switch tool {
    case "remove", "move":
      guard
        let hit = elements.last(where: { $0.contains(a, images: images, tolerance: 5 / scale) }),
        let item = elements.first(where: { $0.id == (hit.containerId ?? hit.id) })
      else { return }
      edit =
        tool == "remove"
        ? ["remove": [item.id]]
        : [
          "change": [
            ["id": item.id, "x": item.x + b.x - a.x, "y": item.y + b.y - a.y] as [String: Any]
          ]
        ]
    default:
      if tool == "text" {
        guard !label.isEmpty else { return }
        shape["text"] = label
        shape["x"] = a.x
        shape["y"] = a.y
      } else if ["freedraw", "arrow", "line"].contains(tool) {
        guard points.count > 1 else { return }
        shape["points"] = (tool == "freedraw" ? points : [a, b]).map { [$0.x, $0.y] }
      } else {
        guard rect.width > 0, rect.height > 0 else { return }
        shape["x"] = rect.minX
        shape["y"] = rect.minY
        shape["width"] = rect.width
        shape["height"] = rect.height
      }
      edit = ["add": [shape]]
    }
    saving = true
    Task { await update(edit) }
  }

  private func update(_ edit: Row?) async {
    saving = true
    defer { saving = false }
    do {
      var change = edit
      repeat {
        pendingRefresh = false
        elements = try await store.board(bot, change)
        change = nil
        let ids = Set(elements.compactMap(\.fileId))
        images = images.filter { ids.contains($0.key) }
        for id in ids where images[id] == nil {
          images[id] = try await store.boardImage(bot, id)
        }
      } while pendingRefresh && !Task.isCancelled
      error = ""
    } catch {
      if Task.isCancelled { return }
      desktopLog.error("Updating whiteboard: \(error.localizedDescription)")
      self.error = error.localizedDescription
    }
  }
}

extension Conversations {
  func boardImage(_ bot: String, _ id: String) async throws -> NSImage {
    let file = try await command("whiteboard.file", ["botId": bot, "id": id]) as? Row
    return try BoardFile(id: id, url: file?.str("url") ?? "").image()
  }
}
