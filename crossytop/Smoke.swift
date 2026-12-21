// Keep the real AppKit window behind other apps throughout the test.
final class TestApplication: NSApplication {
  override func activate(ignoringOtherApps flag: Bool) {}
  override func setActivationPolicy(_ activationPolicy: NSApplication.ActivationPolicy) -> Bool {
    super.setActivationPolicy(.accessory)
  }
}
final class TestWindow: NSWindow {
  override func makeKeyAndOrderFront(_ sender: Any?) {
    ignoresMouseEvents = true
    orderBack(sender)
  }
}

extension NSView {
  fileprivate func firstView<T: NSView>(_ type: T.Type) -> T? {
    if let view = self as? T { return view }
    for child in subviews {
      if let view = child.firstView(type) { return view }
    }
    return nil
  }
}

extension AppDelegate {
  func checkLayout(
    _ window: NSWindow, details: Bool, sidebar: Bool = true, leadingNavigation: Bool = true
  ) async throws {
    var lastCenter: CGFloat?
    try await until("centered chat toolbar and latest message in view") {
      guard let split = window.contentView?.firstView(NSSplitView.self),
        let items = (split.delegate as? NSSplitViewController)?.splitViewItems, items.count == 3,
        items[0].isCollapsed != sidebar && items[2].isCollapsed != details,
        let toolbar = window.toolbar,
        toolbar.visibleItems?.contains(where: { $0.isNavigational }) == leadingNavigation,
        let title = toolbar.items.first(where: {
          toolbar.centeredItemIdentifiers.contains($0.itemIdentifier)
        })?.view
      else { return false }
      let chat = items[1].viewController.view
      let mid = chat.convert(chat.bounds, to: nil).midX
      let pos = title.convert(title.bounds, to: nil).midX
      defer { lastCenter = mid }
      guard mid == lastCenter, abs(pos - mid) < 5,
        abs(title.bounds.width - title.fittingSize.width) < 1
      else { return false }
      guard let scroll = chat.firstView(NSScrollView.self), let document = scroll.documentView
      else { return false }
      guard document.bounds.maxY - scroll.documentVisibleRect.maxY < 8 else { return false }
      print("Details \(details ? "open" : "closed"), chat center \(mid) pt, title center \(pos) pt")
      return true
    }
  }
  // Drive the native clip view as a live scroll, without taking mouse focus.
  func checkReadingPosition(_ split: NSSplitView) async throws {
    let scroll = split.arrangedSubviews[1].firstView(NSScrollView.self)!
    let document = scroll.documentView!
    func move(to y: CGFloat) {
      NotificationCenter.default.post(
        name: NSScrollView.willStartLiveScrollNotification, object: scroll)
      scroll.contentView.scroll(to: CGPoint(x: 0, y: y))
      scroll.reflectScrolledClipView(scroll.contentView)
      NotificationCenter.default.post(
        name: NSScrollView.didEndLiveScrollNotification, object: scroll)
    }
    let width = split.arrangedSubviews[0].frame.width
    move(to: 0)
    try await until("reading older messages") {
      document.bounds.maxY - scroll.documentVisibleRect.maxY > 20
    }
    let oldWidth = scroll.documentVisibleRect.width
    split.setPosition(width + 35, ofDividerAt: 0)
    try await until("resize while reading") {
      abs(scroll.documentVisibleRect.width - oldWidth) > 15
    }
    let home = URL(fileURLWithPath: ProcessInfo.processInfo.environment["MULTIBOTS_HOME"]!)
    try Data().write(to: home.appendingPathComponent("reading-history"))
    try await until("reply while reading") { store.detail.rows("links").count == 2 }
    try await Task.sleep(nanoseconds: 200_000_000)
    guard scroll.documentVisibleRect.minY < 8 else {
      throw CrossyChannel.Failure(
        "Receiving a reply or resizing the chat lost the earlier reading position.")
    }
    move(to: max(0, document.bounds.maxY - scroll.documentVisibleRect.height))
    split.setPosition(width, ofDividerAt: 0)
  }
  func until(_ label: String, _ condition: () -> Bool) async throws {
    for _ in 0..<150 {
      if condition() { return }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    throw CrossyChannel.Failure("Timed out waiting for \(label). \(store.status) \(store.notice)")
  }
  func capture(_ name: String) async throws {
    #if CROSSY_SCREENSHOTS
      try await Task.sleep(nanoseconds: 350_000_000)
      let path = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent(
        name + ".png")
      try await CrossyScreenshot.save(windows[0]!, to: path)
    #endif
  }
  func checkBoard(_ id: String, sample: URL) async throws {
    let board = try await store.board(
      id,
      [
        "add": [
          [
            "type": "rectangle", "x": -90, "y": -80, "width": 60, "height": 40,
            "strokeColor": "#e03131", "backgroundColor": "#2f9e44",
          ]
        ]
      ])
    precondition(board.count == 1)
    let restored = try await store.board(id, nil)
    precondition(restored.first?.width == 60)
    let stroke = try await store.board(
      id, ["add": [["type": "line", "points": [[100, 100], [20, 20]]]]])
    let line = stroke.first { $0.type == "line" }!
    precondition(line.contains(CGPoint(x: 40, y: 40), images: [:], tolerance: 5))
    precondition(!line.contains(CGPoint(x: 130, y: 130), images: [:], tolerance: 5))
    _ = try await store.board(id, ["remove": [line.id]])
    let imageID = UUID().uuidString
    let boardFile = [
      "id": imageID, "mimeType": "image/png",
      "dataURL": "data:image/png;base64," + (try Data(contentsOf: sample)).base64EncodedString(),
    ]
    try await store.command("whiteboard.addFile", ["botId": id, "file": boardFile])
    let imageElement: Row = [
      "id": UUID().uuidString, "type": "image", "fileId": imageID,
      "x": 120, "y": 50, "width": 86, "height": 86, "version": 1, "versionNonce": 2,
      "updated": Int(Date().timeIntervalSince1970 * 1000), "isDeleted": false, "index": NSNull(),
    ]
    try await store.command("whiteboard.save", ["botId": id, "elements": [imageElement]])
    let photo = try await store.board(id, nil).first { $0.fileId == imageID }!
    let point = CGPoint(x: 150, y: 80)
    precondition(!photo.contains(point, images: [:], tolerance: 5))
    let image = try await store.boardImage(id, imageID)
    precondition(photo.contains(point, images: [imageID: image], tolerance: 5))
    // The runtime starts the renderer itself, without opening the board in the app.
    guard let png = try await store.command("whiteboard.image", ["botId": id]) as? String,
      let data = Data(base64Encoded: png), let pixels = NSBitmapImageRep(data: data),
      // The green rectangle starts outside the original canvas at (-90, -80).
      let fill = pixels.colorAt(x: 92, y: 72)?.usingColorSpace(.deviceRGB),
      fill.greenComponent > fill.redComponent && fill.greenComponent > fill.blueComponent,
      let edge = pixels.colorAt(x: 32, y: 72)?.usingColorSpace(.deviceRGB),
      edge.redComponent > edge.greenComponent,
      // Center of the red avatar, including the 16 pt margin at 2×.
      let center = pixels.colorAt(x: pixels.pixelsWide - 118, y: pixels.pixelsHigh - 118)?
        .usingColorSpace(.deviceRGB),
      center.saturationComponent > 0.1
    else { throw CrossyChannel.Failure("The runtime couldn't render the whiteboard image.") }
  }
  func smokeTest() async throws {
    try await until("runtime") {
      store.status == .ready && store.hosts.contains { $0.flag("server") }
    }
    windows[0]!.setContentSize(NSSize(width: 1210, height: 728))
    try await until("native toolbar") { (self.windows[0]?.toolbar?.items.count ?? 0) >= 4 }
    NSApp.appearance = NSAppearance(named: .darkAqua)
    try await capture("welcome")
    guard let menu = NSApp.mainMenu?.items.first?.submenu,
      let item = menu.item(withTitle: "Settings…")
    else { throw CrossyChannel.Failure("The app menu is missing Settings.") }
    guard
      let newGroup = NSApp.mainMenu?.item(withTitle: "Conversation")?.submenu?.item(
        withTitle: "New Group…")
    else { throw CrossyChannel.Failure("The Conversation menu is missing New Group.") }
    precondition(item.keyEquivalent == ",")
    precondition(!validateMenuItem(newGroup))
    menu.performActionForItem(at: menu.index(of: item))
    try await until("settings sheet") { self.windows[0]?.attachedSheet != nil }
    try await capture("settings")
    store.dialog = nil
    try await until("dismiss") { self.windows[0]?.attachedSheet == nil }
    let bot =
      try await store.command(
        "bot.create",
        [
          "name": "Scout", "hue": 210, "accessories": ["hat": "none", "glasses": "sunglasses"],
          "instructions": "Research design history and cite your sources.",
        ]) as! Row
    let id = bot.uid
    try await until("creation event") { store.bots.contains { $0.uid == id } }
    store.select(id)
    try await until("detail") { store.detail.row("bot").uid == id }
    try await store.command("bot.update", ["botId": id, "pinned": true])
    try await until("pin") { store.current.pinned }
    let another =
      try await store.command(
        "bot.create", ["name": "Pip", "hue": 30, "instructions": "Edit essays."]) as! Row
    let group = try await store.feature("groups", "create", ["members": [id, another.uid]]) as! Row
    try await until("group") { store.groups.contains { $0.uid == group.uid } }
    precondition(validateMenuItem(newGroup))
    try await store.command("bot.update", ["botId": id, "pinned": false])
    try await until("unpin") { !store.current.pinned }
    try await store.command(
      "bot.update",
      ["botId": another.uid, "pinned": true, "accessories": ["hat": "party", "glasses": "none"]])
    try await store.command(
      "bot.update",
      [
        "botId": store.bots.first { $0.pinned && $0.uid != another.uid }!.uid,
        "accessories": ["hat": "beanie", "glasses": "none"],
      ])
    for (name, hue, hat, glasses, text) in [
      ("Atlas", 255, "cap", "round", "Which train to the gallery?"),
      ("Books", 345, "none", "square", "Update my reading list."),
      ("Studio", 165, "top-hat", "round", "Any studio notes?"),
      ("Kitchen", 40, "none", "none", "Make a market list."),
      ("Running", 210, "cap", "none", "Plan a weekend run."),
      ("Editor", 15, "none", "round", "Take a look at my first paragraph."),
    ] {
      let other =
        try await store.command(
          "bot.create",
          [
            "name": name, "hue": hue, "instructions": "",
            "accessories": ["hat": hat, "glasses": glasses],
          ]) as! Row
      if name == "Atlas" {
        try await store.command("bot.update", ["botId": other.uid, "pinned": true])
      }
      try await store.command("bot.send", ["botId": other.uid, "text": text, "uploads": []])
    }
    let sample = Bundle.main.url(
      forResource: "0-none-none", withExtension: "png", subdirectory: "avatars")!
    try await checkBoard(id, sample: sample)
    let data = Data("A local test".utf8).base64EncodedString()
    let message =
      try await store.command(
        "bot.send",
        [
          "botId": id, "text": "Can you find three examples of mid-century railway signage?",
          "uploads": [["name": "notes.txt", "type": "text/plain", "data": data]],
        ]) as! Row
    try await until("message") { store.messages.contains { $0.uid == message.uid } }
    try await until("model reply") {
      store.messages.contains { $0.str("role") == "bot" && $0.str("text").contains("one railway") }
    }
    let path = message.rows("attachments").first!.selfPath
    let received = try await store.command("file.read", ["botId": id, "path": path]) as? String
    precondition(received == data)
    let fields = ["botId": id, "messageId": message.uid]
    try await store.command("message.react", fields.merging(["emoji": "👍"]) { _, v in v })
    try await store.command(
      "message.edit",
      fields.merging(["text": "Find three examples of Swiss railway signage."]) { _, v in v })
    try await until("edit") { store.messages.first?.str("text").contains("Swiss") == true }
    try await until("updated model response") {
      store.messages.contains { $0.str("text").contains("different distance") }
    }
    func exchange(_ prompt: String, _ response: String) async throws {
      try await store.command("bot.send", ["botId": id, "text": prompt, "uploads": []])
      try await until(prompt) {
        store.messages.contains { $0.str("role") == "bot" && $0.str("text").contains(response) }
      }
    }
    try await exchange(
      "Make a field guide. Send a photo prompt on Mondays and a contact sheet on Fridays.",
      "Library")
    try await until("routines") { store.detail.rows("routines").count == 2 }
    let pages = try await store.feature("pages", "list", bot: id) as! [Row]
    precondition(pages.contains { $0.str("title").contains("Station lettering") })
    try await exchange("Where should I start?", "wide shot")
    try await exchange("With the same lens for both?", "focal length")
    try await exchange("And what about colour?", "in the shade")
    try await store.command(
      "bot.send", ["botId": id, "text": "Any reference material?", "uploads": []])
    try await until("question sent") {
      store.messages.last?.str("text") == "Any reference material?"
    }
    model.v_inspector = true
    try await until("dictation available") { self.store.dictationHold == nil }
    let window = windows[0]!
    try await checkLayout(window, details: true)
    let split = window.contentView!.firstView(NSSplitView.self)!
    try await checkReadingPosition(split)
    try await checkLayout(window, details: true)
    store.markSeen(store.current)
    try await capture("chat")
    store.inspectorTab = .library
    try await until("cached Library") { store.inspectorItems[id]?.pages.first?.uid == pages[0].uid }
    try await capture("library")
    store.dialog = Dialog("page", pages[0].merging(["botId": id]) { _, new in new })
    try await until("rendered page") {
      guard let web = window.attachedSheet?.contentView?.firstView(WKWebView.self) else {
        return false
      }
      return !web.isLoading && web.url != nil
    }
    try await capture("page")
    store.dialog = nil
    try await until("closed page") { window.attachedSheet == nil }
    store.inspectorTab = .activity
    precondition(store.inspectorItems[id]?.pages.first?.uid == pages[0].uid)
    let longName = "Field research and station lettering archive"
    try await store.command("bot.update", ["botId": id, "name": longName])
    try await until("renamed title") { store.current.str("name") == longName }
    try await checkLayout(window, details: true)
    try await capture("long-title")
    let previous = split.arrangedSubviews[0].frame.width
    split.setPosition(previous > 270 ? 235 : 310, ofDividerAt: 0)
    try await until("resized sidebar") {
      abs(split.arrangedSubviews[0].frame.width - previous) >= 20
    }
    try await checkLayout(window, details: true)
    try await capture("resized")
    split.setPosition(previous, ofDividerAt: 0)
    let frame = window.frame
    window.setContentSize(NSSize(width: 320, height: 160))
    try await until("compact workspace at its minimum size") {
      window.frame.width == 661 && window.contentLayoutRect.height >= 350 && !self.model.v_sidebar
    }
    store.action("toggle")
    try await until("reopen sidebar") { !self.model.v_inspector && self.model.v_sidebar }
    store.action("details")
    try await until("open Details at the minimum width") {
      !self.model.v_sidebar && self.model.v_inspector
        && split.arrangedSubviews[2].frame.width >= 260
    }
    try await checkLayout(window, details: true, sidebar: false, leadingNavigation: false)
    try await capture("minimum-width")
    store.action("toggle")
    try await until("restore sidebar") { !self.model.v_inspector && self.model.v_sidebar }
    try await checkLayout(window, details: false)
    try await capture("minimum-sidebar")
    store.action("toggle")
    try await checkLayout(window, details: false, sidebar: false)
    store.action("toggle")
    try await checkLayout(window, details: false)
    window.setFrame(frame, display: true)
    try await checkLayout(window, details: false)
    store.action("details")
    try await checkLayout(window, details: true)
    store.action("toggle")
    try await checkLayout(window, details: true, sidebar: false)
    try await capture("wide-details")
    store.action("toggle")
    try await checkLayout(window, details: true)
    store.action("details")
    try await checkLayout(window, details: false)
    try await capture("long-title-closed")
    try await store.command("bot.update", ["botId": id, "name": "Scout"])
    try await until("original title") { store.current.str("name") == "Scout" }
    try await checkLayout(window, details: false)
    try await capture("messages")
    NSApp.appearance = NSAppearance(named: .aqua)
    try await capture("chat-light")
    store.drafts[id] = Draft(text: "Keyboard message")
    try await capture("draft")
    func openBoard() async throws {
      self.model.v_board = id
      try await until("whiteboard canvas in the conversation pane") {
        let pane = split.arrangedSubviews[1]
        guard let scroll = pane.firstView(NSScrollView.self), let canvas = scroll.documentView
        else {
          return false
        }
        return pane.firstView(CrossyDraftView.self) == nil
          && canvas.bounds.width > scroll.bounds.width
      }
    }
    try await openBoard()
    store.attach([sample, sample])
    try await until("attached from whiteboard") {
      self.model.v_board.isEmpty && window.firstResponder is CrossyDraftView
    }
    precondition(store.drafts[id]?.files == [sample])
    try await capture("attachments")
    store.drafts[id]?.files = []
    try await until("focused composer") { window.firstResponder is CrossyDraftView }
    let enter = NSEvent.keyEvent(
      with: .keyDown, location: .zero, modifierFlags: [],
      timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: window.windowNumber, context: nil, characters: "\r",
      charactersIgnoringModifiers: "\r",
      isARepeat: false, keyCode: 36)!
    window.sendEvent(enter)
    try await Task.sleep(nanoseconds: 200_000_000)
    try await until("Return in composer") {
      store.messages.contains { $0.str("text") == "Keyboard message" }
    }
    let sent = store.messages.first { $0.str("text") == "Keyboard message" }!
    let draft = Draft(text: "Unsent text", reply: .init(replyingTo: sent), files: [sample])
    store.drafts[id] = draft
    store.drafts[id]?.edit = .init(sent)
    store.drafts[id]?.input = "Edited with Return"
    try await until("editing in the composer") {
      (window.firstResponder as? CrossyDraftView)?.string == "Edited with Return"
    }
    window.sendEvent(enter)
    try await until("restored unsent draft") {
      store.messages.contains { $0.uid == sent.uid && $0.str("text") == "Edited with Return" }
        && store.drafts[id] == draft
        && (window.firstResponder as? CrossyDraftView)?.string == draft.text
    }
    store.drafts[id] = nil
    try await openBoard()
    let routines = Routines(bot: id)
    routines.start()
    routines.start()
    try await until("one routine prompt in visible composer") {
      (window.firstResponder as? CrossyDraftView)?.string == "Create a routine that "
    }
    store.drafts[id] = nil
    let found = try await store.feature("search", "find", ["query": "Swiss"]) as! Row
    let hit = found.rows("messages").first { $0.str("messageId") == message.uid }!
    try await openBoard()
    try await capture("whiteboard")
    store.select(hit.str("botId"), message: hit.str("messageId"))
    try await until("search returns to the first message from the same bot’s board") {
      guard self.model.v_board.isEmpty, store.jump == nil,
        let split = window.contentView?.firstView(NSSplitView.self),
        let scroll = split.arrangedSubviews[1].firstView(NSScrollView.self)
      else { return false }
      return scroll.documentVisibleRect.minY < 8
    }
    let forwarded =
      try await store.command(
        "bot.send",
        [
          "botId": another.uid, "text": "", "uploads": [],
          "forwarded": ["author": "Scout", "text": sent.words],
        ]) as! Row
    precondition(
      forwarded.words == sent.words && Draft.Message(replyingTo: forwarded).text == sent.words)
    let file = URL(fileURLWithPath: ProcessInfo.processInfo.environment["MULTIBOTS_HOME"]!)
      .appendingPathComponent(
        "large.txt")
    let bytes = Data(repeating: 65, count: 4 * 1024 * 1024 + 1)
    try bytes.write(to: file)
    precondition(store.largeFiles(id))
    try await store.sendFiles(id, Draft(text: "Read this", files: [file]))
    try await until("chunked upload") {
      store.detail.rows("files").contains { $0.num("size") == bytes.count }
    }
    let large = store.detail.rows("files").first { $0.num("size") == bytes.count }!
    let saved = file.deletingLastPathComponent().appendingPathComponent("download.txt")
    try Data("previous".utf8).write(to: saved)
    try await store.download(id, large.selfPath, to: saved)
    let checked = try Data(contentsOf: saved)
    precondition(checked == bytes)
    try await store.feature(
      "groups", "send", ["groupId": group.uid, "text": "Hello Scout", "uploads": []])
    try await until("group reply") {
      store.groups.contains { $0.uid == group.uid && store.unread($0) }
    }
    store.select(group.uid)
    precondition(store.detail.isEmpty && store.unread(store.current))
    try await until("group selection") { store.detail.row("group").uid == group.uid }
    store.markSeen(store.current)
    precondition(!store.unread(store.current))
    precondition(store.members(store.current).map(\.uid) == [id, another.uid])
    store.select(id, message: message.uid)
    // The previous history must be available before the next network read.
    precondition(
      store.detail.row("bot").uid == id && store.messages.contains { $0.uid == message.uid })
    try await until("read the first message before sharing") {
      guard let scroll = split.arrangedSubviews[1].firstView(NSScrollView.self) else {
        return false
      }
      return store.jump == nil && scroll.documentVisibleRect.minY < 8
    }
    // Preview the actual share payload locally and dismiss it without publishing.
    precondition(model.v_shareable && model.v_shareHold.isEmpty)
    store.action("share")
    try await until("share preview") {
      store.messages.last?.rows("cards").first?.str("kind") == "template"
    }
    let share = store.messages.last!
    let card = share.rows("cards")[0]
    let starts = card["starts"] as! [[String]]
    precondition(starts.count == 2 && starts.allSatisfy { !$0.isEmpty })
    try await capture("share-preview")
    try await checkLayout(window, details: false)
    try await store.command(
      "card.decide",
      [
        "botId": id, "messageId": share.uid, "cardId": card.uid, "choice": "cancel",
      ])
    try await store.command("message.delete", ["botId": id, "messageId": sent.uid])
    try await until("deleted message left transcript") {
      !store.messages.contains { $0.uid == sent.uid }
    }
    store.select(id, message: sent.uid)
    try await until("stale result dismissed") {
      store.jump == nil && store.notice.contains("no longer")
    }
    store.notice = ""
    let server = store.hosts.first { $0.flag("server") }!
    let hostName = server.str("name")
    try await store.feature(
      "approvals", "setComputer", ["name": hostName, "id": "name:" + hostName, "may": "ask"])
    _ = try await store.feature(
      "approvals", "setScreen", ["name": hostName, "id": server.uid, "may": "never"])
    let settings = try await store.feature("approvals", "settings") as! Row
    precondition(
      settings.rows("choices").contains { $0.uid == server.uid && $0.str("may") == "ask" })
    precondition(settings.row("screens").row(server.uid).str("may") == "never")
    store.channel?.close()
    try await until("reconnect") { store.status == .ready }
    try await store.command("message.delete", fields)
    try await store.feature("groups", "delete", ["groupId": group.uid])
    for bot in [bot, another] { try await store.command("bot.delete", ["botId": bot.uid]) }
    try await until("deletion") {
      !store.bots.contains { $0.uid == id || $0.uid == another.uid } && store.groups.isEmpty
    }
    print("Multibots integration passed")
    NSApp.terminate(nil)
  }
}
