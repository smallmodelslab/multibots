struct BoardItem: Decodable, Identifiable {
  let id: String
  let type: String
  let x, y, width, height: CGFloat
  let text: String?
  let points: [[CGFloat]]?
  var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
}

struct WhiteboardView: View {
  var revision: Int = 0
  let exchange: ([String: Any]?) async throws -> [BoardItem]
  @State private var elements = [BoardItem]()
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
            if let text = item.text, item.type == "text" {
              context.draw(
                Text(text).font(.system(size: 20)), at: item.rect.origin, anchor: .topLeading)
            } else {
              let line = item.points?.compactMap { pair -> CGPoint? in
                guard pair.count == 2 else { return nil }
                return CGPoint(x: pair[0] + item.x, y: pair[1] + item.y)
              }
              draw(
                item.type,
                line ?? [item.rect.origin, CGPoint(x: item.rect.maxX, y: item.rect.maxY)],
                in: &context)
            }
          }
          draw(tool, points, in: &context)
        }.frame(width: 2200 * scale, height: 1600 * scale)
          .contentShape(Rectangle()).gesture(
            DragGesture(minimumDistance: 0)
              .onChanged { event in
                if !saving {
                  points.append(CGPoint(x: event.location.x / scale, y: event.location.y / scale))
                }
              }.onEnded { _ in finish() })
      }.background(Color(nsColor: .textBackgroundColor))
    }.task { await update(nil) }.onChange(of: revision) { _ in
      if !saving { Task { await update(nil) } }
    }
  }

  func draw(_ kind: String, _ samples: [CGPoint], in context: inout GraphicsContext) {
    guard let a = samples.first, let b = samples.last else { return }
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
    case "freedraw": path.addLines(samples)
    case "line", "arrow":
      path.addLines([a, b])
      if kind == "arrow" {
        let angle = atan2(b.y - a.y, b.x - a.x)
        for delta in [-0.45, 0.45] {
          path.move(to: b)
          path.addLine(
            to: CGPoint(x: b.x - 12 * cos(angle + delta), y: b.y - 12 * sin(angle + delta)))
        }
      }
    default: return
    }
    context.stroke(path, with: .foreground, lineWidth: 2)
  }

  func finish() {
    defer { points = [] }
    guard !saving, let a = points.first, let b = points.last else { return }
    let rect = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y).standardized
    var shape: [String: Any] = ["type": tool]
    var edit: [String: Any]
    switch tool {
    case "remove", "move":
      guard let item = elements.last(where: { $0.rect.insetBy(dx: -5, dy: -5).contains(a) }) else {
        return
      }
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

  func update(_ edit: [String: Any]?) async {
    saving = true
    defer { saving = false }
    do {
      elements = try await exchange(edit)
      error = ""
    } catch { self.error = error.localizedDescription }
  }
}

struct LiveBoard: View {
  let bot: String
  @ObservedObject var store = app.store
  var body: some View {
    WhiteboardView(revision: store.boardRevision) { edit in try await store.board(bot, edit) }
  }
}
