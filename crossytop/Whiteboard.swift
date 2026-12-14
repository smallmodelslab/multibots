struct BoardItem: Decodable, Identifiable {
  let id: String
  let type: String
  let x, y, width, height: CGFloat
  let text: String?
  let points: [[CGFloat]]?
  let containerId, fileId: String?
  let fontSize, angle: CGFloat?
  var rect: CGRect { CGRect(x: x, y: y, width: width, height: height).standardized }

  // A line starts at (x,y). Its other points may be to the left or above it.
  var samples: [CGPoint] {
    points?.compactMap { pair in
      pair.count == 2 ? CGPoint(x: pair[0] + x, y: pair[1] + y) : nil
    } ?? [rect.origin, CGPoint(x: rect.maxX, y: rect.maxY)]
  }
  var path: Path? { Self.path(type, samples) }
  var rotation: CGAffineTransform {
    guard let angle, angle != 0 else { return .identity }
    let bounds = points == nil ? rect : path?.boundingRect ?? rect
    return CGAffineTransform(translationX: bounds.midX, y: bounds.midY)
      .rotated(by: angle).translatedBy(x: -bounds.midX, y: -bounds.midY)
  }
  func contains(_ point: CGPoint, images: [String: NSImage], tolerance: CGFloat) -> Bool {
    let p = point.applying(rotation.inverted())
    if type == "text" { return text?.isEmpty == false && rect.contains(p) }
    if type == "image" { return fileId.flatMap { images[$0] } != nil && rect.contains(p) }
    guard let path else { return false }
    if points == nil && path.contains(p) { return true }
    return path.strokedPath(.init(lineWidth: 2 * tolerance, lineCap: .round, lineJoin: .round))
      .contains(p)
  }

  static func path(_ kind: String, _ samples: [CGPoint]) -> Path? {
    guard let a = samples.first, let b = samples.last else { return nil }
    let rect = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y).standardized
    var path = Path()
    switch kind {
    case "rectangle": path.addRect(rect)
    case "ellipse": path.addEllipse(in: rect)
    case "diamond":
      path.addLines([
        CGPoint(x: rect.midX, y: rect.minY), CGPoint(x: rect.maxX, y: rect.midY),
        CGPoint(x: rect.midX, y: rect.maxY), CGPoint(x: rect.minX, y: rect.midY),
      ])
      path.closeSubpath()
    case "freedraw", "line", "arrow":
      guard samples.count >= 2 else { return nil }
      path.addLines(samples)
      if kind == "arrow" {
        let a = samples[samples.count - 2]
        let angle = atan2(b.y - a.y, b.x - a.x)
        for delta in [-0.45, 0.45] {
          path.move(to: b)
          path.addLine(
            to: CGPoint(x: b.x - 12 * cos(angle + delta), y: b.y - 12 * sin(angle + delta)))
        }
      }
    default: return nil
    }
    return path
  }

}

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
          context.scaleBy(x: scale, y: scale)
          for item in elements {
            var layer = context
            layer.concatenate(item.rotation)
            if item.type == "text", let text = item.text {
              layer.draw(
                Text(text).font(.system(size: item.fontSize ?? 20)), at: item.rect.origin,
                anchor: .topLeading)
            } else if item.type == "image", let file = item.fileId, let image = images[file] {
              layer.draw(Image(nsImage: image), in: item.rect)
            } else if let path = item.path {
              layer.stroke(path, with: .foreground, lineWidth: 2)
            }
          }
          if let path = BoardItem.path(tool, points) {
            context.stroke(path, with: .foreground, lineWidth: 2)
          }
        }.frame(width: 2200 * scale, height: 1600 * scale)
          .contentShape(Rectangle()).gesture(
            DragGesture(minimumDistance: 0)
              .onChanged { event in
                if !saving {
                  points.append(CGPoint(x: event.location.x / scale, y: event.location.y / scale))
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
    guard let url = file?.str("url"), url.hasPrefix("data:image/"),
      let comma = url.firstIndex(of: ","),
      let data = Data(base64Encoded: String(url[url.index(after: comma)...])),
      let image = NSImage(data: data)
    else {
      throw CrossyChannel.Failure("Couldn’t decode whiteboard image \(id).")
    }
    return image
  }
}
