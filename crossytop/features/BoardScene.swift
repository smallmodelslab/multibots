import SwiftUI

struct BoardItem: Decodable, Identifiable {
  let id: String
  let type: String
  let x, y, width, height: CGFloat
  let text: String?
  let isDeleted: Bool?
  let points: [[CGFloat]]?
  let containerId, fileId: String?
  let fontSize, angle: CGFloat?
  let strokeColor, backgroundColor: String?
  let strokeWidth, opacity: Double?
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
  var bounds: CGRect {
    (path?.boundingRect ?? rect).applying(rotation)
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

struct BoardFile: Decodable {
  let id: String
  let url: String

  func image() throws -> NSImage {
    guard url.hasPrefix("data:image/"), let comma = url.firstIndex(of: ","),
      let data = Data(base64Encoded: String(url[url.index(after: comma)...])),
      let image = NSImage(data: data)
    else {
      throw CocoaError(
        .fileReadCorruptFile,
        userInfo: [
          NSLocalizedDescriptionKey: "Couldn’t decode whiteboard image \(id)."
        ])
    }
    return image
  }
}

// Both the editable canvas and the runtime's PNG use exactly these layers.
struct BoardScene {
  let elements: [BoardItem]
  let images: [String: NSImage]

  var bounds: CGRect { elements.reduce(.null) { $0.union($1.bounds) } }

  // Excalidraw stores its palette as CSS hex. Use the system foreground
  // for the default ink so it stays visible on the Mac's dark canvas.
  private func color(_ value: String?) -> Color? {
    guard let value else { return nil }
    switch value.lowercased() {
    case "transparent": return .clear
    case "red": return .red
    case "green": return .green
    case "blue": return .blue
    case "black": return .black
    case "white": return .white
    default: break
    }
    guard value.hasPrefix("#") else { return nil }
    var hex = String(value.dropFirst())
    if hex.count == 3 || hex.count == 4 { hex = hex.map { "\($0)\($0)" }.joined() }
    if hex.count == 6 { hex += "ff" }
    guard hex.count == 8, let rgba = UInt32(hex, radix: 16) else { return nil }
    func component(_ shift: Int) -> Double { Double((rgba >> shift) & 255) / 255 }
    return Color(
      .sRGB, red: component(24), green: component(16), blue: component(8), opacity: component(0))
  }

  func draw(in context: GraphicsContext) {
    for item in elements {
      var layer = context
      layer.concatenate(item.rotation)
      layer.opacity = (item.opacity ?? 100) / 100
      let ink: Color =
        item.strokeColor == "#1e1e1e" ? .primary : color(item.strokeColor) ?? .primary
      if item.type == "text", let text = item.text {
        layer.draw(
          Text(text).font(.system(size: item.fontSize ?? 20)).foregroundColor(ink),
          at: item.rect.origin,
          anchor: .topLeading)
      } else if item.type == "image", let file = item.fileId, let image = images[file] {
        layer.draw(Image(nsImage: image), in: item.rect)
      } else if let path = item.path {
        if let fill = color(item.backgroundColor) { layer.fill(path, with: .color(fill)) }
        layer.stroke(path, with: .color(ink), lineWidth: item.strokeWidth ?? 2)
      }
    }
  }
}
