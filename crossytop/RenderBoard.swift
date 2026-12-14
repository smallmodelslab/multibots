import SwiftUI

// The runtime launches this helper even when the chat window is closed.
// It sends a scene on stdin and expects just a base64-encoded PNG on stdout.
@main
struct RenderBoard: Decodable {
  let elements: [BoardItem]
  let files: [BoardFile]

  @MainActor static func main() {
    do {
      let input = FileHandle.standardInput.readDataToEndOfFile()
      let board = try JSONDecoder().decode(Self.self, from: input)
      let png = try board.render()
      FileHandle.standardOutput.write(png.base64EncodedData())
    } catch {
      FileHandle.standardError.write(Data("Rendering the whiteboard failed: \(error)\n".utf8))
      exit(1)
    }
  }

  @MainActor func render() throws -> Data {
    let visible = elements.filter { $0.isDeleted != true }
    let used = Set(visible.compactMap(\.fileId))
    var images = [String: NSImage]()
    for file in files where used.contains(file.id) {
      images[file.id] = try file.image()
    }
    let scene = BoardScene(elements: visible, images: images)
    let bounds = visible.reduce(CGRect.null) { $0.union($1.bounds) }
    guard !bounds.isNull else { throw CocoaError(.fileReadCorruptFile) }
    let area = bounds.insetBy(dx: -16, dy: -16)
    let scale = min(2, 1600 / max(area.width, area.height))
    let canvas = Canvas { context, _ in
      context.scaleBy(x: scale, y: scale)
      context.translateBy(x: -area.minX, y: -area.minY)
      scene.draw(in: context)
    }
    .frame(width: ceil(area.width * scale), height: ceil(area.height * scale))
    .background(Color.white).environment(\.colorScheme, .light)
    guard let image = ImageRenderer(content: canvas).cgImage,
      let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    else { throw CocoaError(.fileWriteUnknown) }
    return png
  }
}
