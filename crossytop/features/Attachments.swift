extension Conversations {
  func saveFile(_ id: String, _ path: String) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = (path as NSString).lastPathComponent
    guard panel.runModal() == .OK, let url = panel.url else { return }
    perform { try await self.download(id, path, to: url) }
  }

  func download(_ id: String, _ path: String, to url: URL) async throws {
    guard largeFiles(id) else {
      guard let value = try await command("file.read", ["botId": id, "path": path]) as? String,
        let data = Data(base64Encoded: value)
      else { throw CrossyChannel.Failure("Couldn’t decode the download of \(path).") }
      try data.write(to: url, options: .atomic)
      return
    }

    // Keep any existing document intact until every part has arrived.
    let files = FileManager.default
    let directory = try files.url(
      for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: url, create: true)
    defer { try? files.removeItem(at: directory) }
    let temporary = directory.appendingPathComponent("download")
    try Data().write(to: temporary)
    let handle = try FileHandle(forWritingTo: temporary)
    do {
      var from = 0
      var expected: Int?
      repeat {
        try Task.checkCancellation()
        let result = try await feature("library", "read", ["path": path, "from": from], bot: id)
        guard let part = result as? Row, let size = part["size"] as? Int,
          expected == nil || expected == size,
          let encoded = part["data"] as? String, let data = Data(base64Encoded: encoded),
          data.count <= size - from, !data.isEmpty || from == size
        else { throw CrossyChannel.Failure("Invalid or changed file at byte \(from) of \(path).") }
        try await Task.detached { try handle.write(contentsOf: data) }.value
        expected = size
        from += data.count
      } while from != expected
      try handle.close()
    } catch {
      try? handle.close()
      throw error
    }
    if files.fileExists(atPath: url.path) {
      _ = try files.replaceItemAt(url, withItemAt: temporary)
    } else {
      try files.moveItem(at: temporary, to: url)
    }
  }

  func sendFiles(_ id: String, _ draft: Draft) async throws {
    var files = [Row]()
    for file in draft.files {
      let upload = UUID().uuidString
      let handle = try FileHandle(forReadingFrom: file)
      defer { try? handle.close() }
      let size = Int(try handle.seekToEnd())
      try handle.seek(toOffset: 0)
      let mime =
        UTType(filenameExtension: file.pathExtension)?.preferredMIMEType
        ?? "application/octet-stream"
      var at = 0
      repeat {
        let data = try await Task.detached { try handle.read(upToCount: 4 * 1024 * 1024) ?? Data() }
          .value
        guard size == 0 || !data.isEmpty else {
          throw CrossyChannel.Failure("The file changed while uploading.")
        }
        let input: Row = [
          "id": upload, "name": file.lastPathComponent, "type": mime, "size": size, "at": at,
          "data": data.base64EncodedString(),
        ]
        let result = try await feature("library", "upload", input, bot: id)
        if let saved = result as? Row { files.append(saved) }
        at += data.count
      } while at < size
    }
    guard files.count == draft.files.count else {
      throw CrossyChannel.Failure("Upload incomplete.")
    }
    var request: Row = ["files": files, "text": draft.text]
    request["replyTo"] = draft.reply?.id
    try await feature("library", "send", request, bot: id)
  }
}
