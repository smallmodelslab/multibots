import Combine
import OSLog
import UniformTypeIdentifiers
import UserNotifications

private let desktopLog = Logger(subsystem: "com.multibots.crossytop", category: "desktop")

extension View {
  func disabled(_ condition: Bool, reason: String) -> some View {
    disabled(condition).help(Text(verbatim: condition ? reason : ""))
  }
}

typealias Row = [String: Any]
extension Dictionary where Key == String, Value == Any {
  func str(_ key: String) -> String { self[key] as? String ?? "" }
  func flag(_ key: String) -> Bool { self[key] as? Bool ?? false }
  func num(_ key: String) -> Int { self[key] as? Int ?? 0 }
  func row(_ key: String) -> Row { self[key] as? Row ?? [:] }
  func rows(_ key: String) -> [Row] { self[key] as? [Row] ?? [] }
  func strings(_ key: String) -> [String] { self[key] as? [String] ?? [] }
  var uid: String { str("id") }
  var group: Bool { self["members"] != nil }
  var pinned: Bool { num("pinnedAt") > 0 }
}
struct Dialog: Identifiable {
  let id = UUID()
  let kind: String
  let item: Row
  init(_ kind: String, _ item: Row = [:]) {
    self.kind = kind
    self.item = item
  }
}
struct Draft: Equatable {
  struct Message: Equatable {
    let id: String
    var text: String

    init(_ row: Row) {
      id = row.uid
      text = row.str("text")
    }

    init(replyingTo row: Row) {
      id = row.uid
      text = row.excerpt
    }
  }
  var text = ""
  var reply: Message?
  var edit: Message?
  var files = [URL]()

  // Editing a sent message leaves the unsent text, reply and attachments intact.
  var input: String {
    get { edit?.text ?? text }
    set {
      if edit != nil { edit?.text = newValue } else { text = newValue }
    }
  }
}
@MainActor var app: AppDelegate { NSApp.delegate as! AppDelegate }

@MainActor final class Conversations: ObservableObject {
  @Published var state = Row()
  @Published var bots = [Row]()
  @Published var teams = [Row]()
  @Published var roster = Row()
  @Published var notifications = Row()
  @Published private var seenGroups =
    UserDefaults.standard.dictionary(forKey: "seenGroups") as? [String: String] ?? [:]
  @Published var groups = [Row]()
  @Published var selected = ""
  @Published var boardRevision = 0
  @Published var libraryRevision = 0
  @Published var inspectorItems = [String: InspectorItems]()
  @Published var inspectorTab = InspectorTab.activity
  @Published var compactTitle = false
  @Published var voiceOptions = Row()
  @Published var updatingComputers = false
  @Published private var details = [String: Row]()
  @Published private(set) var refreshing = false
  @Published var notice = ""
  enum Status: Equatable {
    case connecting(String)
    case ready
    case failed(String)
  }
  @Published var status = Status.connecting("Connecting…")
  @Published var dialog: Dialog?
  @Published var searchFocus = 0
  @Published var composerFocus = 0
  @Published var jump: ChatTarget?
  @Published var drafts = [String: Draft]()
  @Published var sending = Set<String>()
  @Published var signingIn = [String: UUID]()
  @Published var signingOut = [String: UUID]()
  var channel: CrossyChannel?
  private var dirty = false
  private var pendingFeatures = Set<String>()
  private var retry = 0
  private var teamRefresh: Task<Void, Never>?
  var hosts: [Row] { state.rows("hosts") }
  func team(_ id: String) -> Row? { teams.first { $0.row("chat").uid == id } }
  func teamHold(_ id: String) -> String? {
    guard let team = team(id), team.flag("gone") else { return nil }
    return "You’re no longer a member of \(team.str("name"))."
  }
  func hidden(_ id: String) -> Bool { roster.row("hidden").row(id).flag("hidden") }
  func organize(_ field: String, _ id: String, _ key: String, _ value: Any) {
    var record = roster.row(field).row(id)
    record[key] = value
    record["at"] = max(Int(Date().timeIntervalSince1970 * 1000), record.num("at") + 1)
    perform { try await self.feature("roster", "change", [field: [id: record]]) }
  }
  var current: Row { (bots + groups).first { $0.uid == selected } ?? [:] }
  var detail: Row { details[selected] ?? [:] }
  var messages: [Row] { detail.rows("messages") }
  func members(_ group: Row) -> [Row] {
    group.strings("members").compactMap { id in bots.first { $0.uid == id } }
  }
  var groupCandidates: [Row] { bots.filter { team($0.uid) == nil } }
  var newGroupHold: String? {
    guard supports("groups") else { return "Connect a server that supports group chats." }
    return groupCandidates.count < 2 ? "Create at least two local bots to start a group." : nil
  }
  func featureHold(_ feature: String, for bot: Row) -> String? {
    guard let host = hosts.first(where: { $0.uid == bot.str("server") }), host.flag("online")
    else { return "Connect the computer running \(name(bot)) first." }
    return host.strings("can").contains(feature)
      ? nil : "Update Multibots on \(host.str("name")) first."
  }
  func writers(in chat: Row) -> [Row] {
    if !chat.group { return chat.str("working").isEmpty ? [] : [chat] }
    return bots.filter {
      !$0.str("working").isEmpty && $0.str("workingOn") == "groups:" + chat.uid
    }
  }
  func name(_ row: Row) -> String {
    if !row.str("name").isEmpty { return row.str("name") }
    let names = members(row).map { $0.str("name") }
    return names.isEmpty ? "Group" : names.formatted(.list(type: .and))
  }
  func supports(_ feature: String) -> Bool {
    hosts.contains { $0.strings("can").contains(feature) }
  }
  func connect() {
    guard channel == nil else { return }
    status = .connecting("Connecting…")
    let c = CrossyChannel()
    channel = c
    c.event = { [weak self, weak c] event, value in
      guard let self, self.channel === c else { return }
      switch event {
      case "voiceOptions": self.voiceOptions = value as? Row ?? [:]
      case "progress":
        guard let info = value as? Row else { return }
        switch info.str("step") {
        case "downloading":
          let percent = 100 * info.num("received") / max(1, info.num("total"))
          self.status = .connecting("Downloading Multibots runtime (\(percent)%)…")
        case "starting": self.status = .connecting("Starting Multibots runtime…")
        case "installing": self.status = .connecting("Installing Multibots runtime…")
        case "updating": self.status = .connecting("Updating Multibots runtime…")
        default: break
        }
      case "failed":
        let reason = value as? String ?? "The Multibots helper stopped during setup."
        desktopLog.error("Runtime setup failed: \(reason)")
        self.status = .failed(reason)
      case "open":
        if let url = URL(string: value as? String ?? ""), url.scheme == "https" {
          NSWorkspace.shared.open(url)
        }
      case "state":
        self.state = value as? Row ?? [:]
        self.refresh()
      case "change":
        let change = value as? Row ?? [:]
        if change.flag("whiteboard") { self.boardRevision += 1 }
        if ["pages", "skills", "library"].contains(change.str("feature")) {
          self.libraryRevision += 1
        }
        self.refresh(feature: change.str("feature"))
      default: break
      }
    }
    c.disconnected = { [weak self, weak c] error in
      guard let self, self.channel === c else { return }
      self.channel = nil
      self.details.removeAll()
      self.signingIn.removeAll()
      self.signingOut.removeAll()
      self.teamRefresh?.cancel()
      self.libraryRevision += 1
      app.model.v_board = ""
      if case .failed = self.status { return }
      desktopLog.error("Runtime connection closed: \(error.localizedDescription)")
      guard self.retry < 3 else {
        self.retry = 0
        self.status = .failed(error.localizedDescription)
        return
      }
      self.status = .connecting("Reconnecting…")
      self.retry += 1
      DispatchQueue.main.asyncAfter(deadline: .now() + Double(self.retry)) { [weak self] in
        if self?.channel == nil { self?.connect() }
      }
    }
    do {
      try c.start(Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/MultibotsBridge"))
    } catch {
      c.close(error)
      return
    }
    Task {
      do {
        _ = try await c.request(
          "windowCan",
          [
            [
              "features", "looks", "groups", "search", "skills", "triggers", "approvals", "vault",
              "voice",
              "library", "pages", "templates", "takeover", "newbots", "team", "drafts", "primary",
              "email",
              "memory", "notifications", "roster", "connectors",
            ]
          ])
        let info = try await c.request("state")
        guard channel === c else { return }
        state = info as? Row ?? [:]
        status = .ready
        retry = 0
        refresh()
        let renderer = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/RenderBoard")
        do {
          _ = try await c.request("registerRenderer", [[renderer.path]])
        } catch {
          if channel === c { show(error) }
        }
      } catch { c.close(error) }
    }
  }
  @discardableResult func rpc(_ method: String, _ args: [Any] = []) async throws -> Any {
    guard let channel else { throw CrossyChannel.Failure("Runtime unavailable.") }
    return try await channel.request(method, args)
  }
  @discardableResult func command(_ type: String, _ fields: Row = [:]) async throws -> Any {
    try await rpc("call", [fields.merging(["type": type]) { _, new in new }])
  }
  @discardableResult func feature(
    _ feature: String, _ name: String, _ input: Any = NSNull(), bot: String? = nil
  )
    async throws -> Any
  {
    var fields: Row = ["feature": feature, "name": name, "input": input]
    fields["botId"] = bot
    return try await command("feature", fields)
  }
  func signInAccount(_ key: String, method: String) {
    guard signingIn[key] == nil, signingOut[key] == nil else { return }
    let id = UUID()
    signingIn[key] = id
    perform {
      defer { if self.signingIn[key] == id { self.signingIn.removeValue(forKey: key) } }
      try await self.rpc(method)
    }
  }
  func signOutAccount(_ key: String, method: String) {
    guard signingOut[key] == nil else { return }
    let id = UUID()
    signingOut[key] = id
    perform {
      defer { if self.signingOut[key] == id { self.signingOut.removeValue(forKey: key) } }
      try await self.rpc(method)
    }
  }
  func perform(_ work: @escaping @MainActor () async throws -> Void) {
    Task {
      do {
        try await work()
        refresh()
      } catch { show(error) }
    }
  }
  func show(_ error: Error) {
    desktopLog.error("Desktop action failed: \(error.localizedDescription)")
    notice = error.localizedDescription
    if dialog != nil {
      let alert = NSAlert(error: error)
      alert.runModal()
    }
  }
  func board(_ bot: String, _ edit: Row?) async throws -> [BoardItem] {
    let value = try await rpc("board", [bot, (edit as Any?) ?? NSNull()])
    return try JSONDecoder().decode(
      [BoardItem].self, from: JSONSerialization.data(withJSONObject: value))
  }
  func updateTitle() {
    let bot = current
    app.model.v_title = bot.isEmpty ? "Multibots" : name(bot)
    app.model.v_shareable = !bot.isEmpty && !bot.group && team(bot.uid) == nil
    app.model.v_shareHold = featureHold("templates", for: bot) ?? ""
  }
  func select(_ id: String, message: String = "") {
    app.model.v_board = ""
    if id != selected { inspectorTab = .activity }
    selected = id
    jump = message.isEmpty ? nil : .message(message)
    app.model.v_selected = !id.isEmpty
    if id.isEmpty { app.model.v_inspector = false }
    updateTitle()
    UserDefaults.standard.set(id, forKey: "conversation")
    refresh()
  }
  private func refreshTeams() async throws {
    // The relay subscription expires after ten minutes. A failed initial
    // lookup has no live socket, so retry it without waiting for an event.
    teamRefresh?.cancel()
    var retrySoon = true
    defer {
      if retrySoon || teams.contains(where: { !$0.flag("gone") }) {
        let delay = retrySoon ? 10 : 4 * 60
        teamRefresh = Task { [weak self] in
          do { try await Task.sleep(for: .seconds(delay)) } catch { return }
          self?.refresh(feature: "team")
        }
      }
    }
    teams = try await feature("team", "list") as? [Row] ?? []
    retrySoon = teams.contains { !$0.flag("gone") && !$0.flag("live") }
  }

  // One refresh at a time. A push arriving during a read schedules another
  // pass. Never put the response into a newly selected conversation.
  func refresh(feature changed: String = "*") {
    pendingFeatures.insert(changed.isEmpty ? "*" : changed)
    dirty = true
    guard !refreshing, status == .ready, state.row("waiting").isEmpty else { return }
    refreshing = true
    Task {
      defer { refreshing = false }
      while dirty && status == .ready {
        dirty = false
        let pending = pendingFeatures
        pendingFeatures.removeAll()
        let loadAll = pending.contains("*")
        @MainActor func needs(_ name: String) -> Bool {
          supports(name) && (loadAll || pending.contains(name))
        }
        do {
          var all = try await command("bots.list") as? [Row] ?? []
          // Optional features must not prevent the base chat from loading.
          do {
            if needs("groups") { groups = try await feature("groups", "list") as? [Row] ?? [] }
            if needs("team") { try await refreshTeams() }
            if needs("roster") { roster = try await feature("roster", "get") as? Row ?? [:] }
            if needs("notifications") {
              notifications = try await feature("notifications", "get") as? Row ?? [:]
            }
          } catch {
            if status == .ready {
              desktopLog.error("Refreshing conversations: \(error.localizedDescription)")
              notice = error.localizedDescription
            }
          }
          all += teams.map { $0.row("chat") }.filter { !$0.uid.isEmpty }
          if current.isEmpty && dirty && !selected.isEmpty
            && !all.contains(where: { $0.uid == selected })
          {
            // A command selected a new bot after this read began.
            continue
          }
          notifyChanges(all)
          bots = all
          app.model.v_canGroup = newGroupHold == nil
          let active = Set(bots.map(\.uid))
          if !inspectorItems.keys.allSatisfy(active.contains) {
            inspectorItems = inspectorItems.filter { active.contains($0.key) }
          }
          let chats = active.union(groups.map(\.uid))
          if !details.keys.allSatisfy(chats.contains) {
            details = details.filter { chats.contains($0.key) }
          }
          updateBadge()
          if current.isEmpty {
            let saved = UserDefaults.standard.string(forKey: "conversation") ?? ""
            let visible = (all + groups).filter { !hidden($0.uid) }
            let first = visible.first { $0.uid == saved } ?? visible.first
            if let first { select(first.uid) } else if !selected.isEmpty { select("") }
            continue
          }
          let id = selected
          updateTitle()
          let requested = jump
          let result =
            current.group
            ? try await feature("groups", "get", ["groupId": id])
            : try await command("bot.get", ["botId": id])
          guard let history = result as? Row, history["messages"] is [Row] else {
            throw CrossyChannel.Failure("The server returned no history for conversation \(id).")
          }
          details[id] = history
          if selected == id {
            if case .message(let target) = requested, requested == jump,
              !messages.contains(where: { $0.uid == target })
            {
              jump = nil
              notice = "That message is no longer in this conversation."
            }
          }
        } catch {
          if status == .ready {
            desktopLog.error("Refreshing conversations: \(error.localizedDescription)")
            notice = error.localizedDescription
          }
        }
      }
    }
  }
  func largeFiles(_ id: String) -> Bool {
    guard let bot = bots.first(where: { $0.uid == id }), team(id) == nil else { return false }
    return hosts.first { $0.uid == bot.str("server") }?.strings("can").contains("library") ?? false
  }
  private var draftHold: String? {
    if selected.isEmpty { return "Select a conversation first." }
    if drafts[selected]?.edit != nil || sending.contains(selected) {
      return "Finish editing or sending the current message first."
    }
    return teamHold(selected)
  }
  var canAttach: Bool { draftHold == nil }

  func focusComposer() {
    app.model.v_board = ""
    composerFocus += 1
  }

  func checkDraft() -> Bool {
    guard let reason = draftHold else { return true }
    app.model.v_board = ""
    notice = reason
    return false
  }

  func attach(_ urls: [URL]) {
    guard checkDraft() else { return }
    focusComposer()
    var files = drafts[selected]?.files ?? []
    for url in urls where url.isFileURL && !files.contains(url) {
      let limit = largeFiles(selected) ? 20 : 10
      guard files.count < limit else {
        notice = "Attach up to \(limit) files."
        break
      }
      files.append(url)
    }
    drafts[selected, default: Draft()].files = files
  }
  func notifyChanges(_ latest: [Row]) {
    guard UserDefaults.standard.bool(forKey: "notifications"), !NSApp.isActive else { return }
    let previous = Dictionary(
      bots.map { ($0.uid, $0.row("last").uid) }, uniquingKeysWith: { _, new in new })
    for bot in latest {
      let message = bot.row("last")
      guard let old = previous[bot.uid], old != message.uid, unread(bot),
        notifications.row(bot.uid)["on"] as? Bool != false
      else { continue }
      let content = UNMutableNotificationContent()
      content.title = name(bot)
      content.body = bot.num("waiting") > 0 ? "A decision is waiting." : "New message"
      content.userInfo = ["conversation": bot.uid]
      content.sound = .default
      UNUserNotificationCenter.current().add(
        UNNotificationRequest(identifier: bot.uid, content: content, trigger: nil)
      ) { error in
        if let error {
          desktopLog.error("Posting conversation notification: \(error.localizedDescription)")
        }
      }
    }
  }
  private func updateBadge() {
    let unseen = (bots + groups).filter {
      unread($0) && notifications.row($0.uid)["on"] as? Bool != false
    }.count
    NSApp.dockTile.badgeLabel = unseen == 0 ? nil : String(unseen)
  }
  func markSeen(_ bot: Row, unread: Bool = false) {
    if bot.group {
      let last = bot.row("last").str("messageId")
      guard !last.isEmpty && seenGroups[bot.uid] != last else { return }
      seenGroups[bot.uid] = last
      UserDefaults.standard.set(seenGroups, forKey: "seenGroups")
      updateBadge()
      return
    }
    guard supports("notifications"), !bot.uid.isEmpty else { return }
    let last = bot.row("last").uid
    let seen = notifications.row(bot.uid).row("seen")
    guard unread || (!last.isEmpty && seen.str("id") != last) else { return }
    let mark: Row = [
      "id": unread ? NSNull() as Any : last,
      "at": max(Int(Date().timeIntervalSince1970 * 1000), seen.num("at") + 1),
    ]
    perform { try await self.feature("notifications", "see", [bot.uid: mark]) }
  }
  func unread(_ bot: Row) -> Bool {
    let last = bot.row("last")
    let seen = notifications.row(bot.uid).row("seen")
    if bot.group {
      return !last.isEmpty && last.str("role") != "user"
        && seenGroups[bot.uid] != last.str("messageId")
    }
    if seen["id"] is NSNull {
      return !last.isOwnMessage || last.num("at") <= seen.num("at")
    }
    return !last.isEmpty && !last.isOwnMessage && !last.flag("known")
      && last.uid != seen.str("id")
  }
  func edit(_ row: Row) {
    if let team = team(row.uid) {
      dialog = Dialog("team", team)
    } else {
      dialog = Dialog(row.group ? "group" : "new", row)
    }
  }
  func action(_ key: String) {
    switch key {
    case "find":
      searchFocus += 1
    case "attach":
      guard checkDraft() else { return }
      let conversation = selected
      let panel = NSOpenPanel()
      panel.allowsMultipleSelection = true
      if panel.runModal() == .OK && selected == conversation { attach(panel.urls) }
    case "toggle":
      app.model.v_sidebar.toggle()
    case "group":
      if let reason = newGroupHold { notice = reason } else { dialog = Dialog("group") }
    case "details":
      if !selected.isEmpty { app.model.v_inspector.toggle() }
    case "share":
      share(current)
    case "edit": edit(current)
    default: dialog = Dialog(key)
    }
  }
  func share(_ bot: Row) {
    if let reason = featureHold("templates", for: bot) {
      notice = reason
      return
    }
    let id = bot.uid
    if selected != id || !app.model.v_board.isEmpty { select(id) }
    perform {
      try await self.feature("templates", "build", bot: id)
      if self.selected == id { self.jump = .latest }
    }
  }
}

final class AppDelegate: CrossyTopDelegate, UNUserNotificationCenterDelegate {
  #if SMOKE
    override class var applicationInstance: NSApplication { TestApplication.shared }
    override func makeWindow(at index: Int, content: NSViewController) -> NSWindow {
      TestWindow(contentViewController: content)
    }
  #endif
  let store = Conversations()
  private var commands: AnyCancellable?
  override func applicationDidFinishLaunching(_ notification: Notification) {
    commands = $model.map(\.v_action).removeDuplicates().filter { !$0.isEmpty }
      .receive(on: DispatchQueue.main).sink { [weak self] key in
        self?.model.v_action = ""
        self?.store.action(key)
      }
    super.applicationDidFinishLaunching(notification)
    UNUserNotificationCenter.current().delegate = self
    store.connect()
    #if SMOKE
      installMenu(for: 0)
      Task {
        do { try await smokeTest() } catch {
          FileHandle.standardError.write(
            Data("Multibots integration failed: \(error.localizedDescription)\n".utf8))
          exit(1)
        }
      }
    #endif
  }
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let id = response.notification.request.content.userInfo["conversation"] as? String
    Task { @MainActor in
      if let id {
        self.store.select(id)
        NSApp.activate(ignoringOtherApps: true)
        self.windows[0]?.makeKeyAndOrderFront(nil)
      }
      completionHandler()
    }
  }
  override func installMenu(for index: Int) {
    super.installMenu(for: index)
    if let bar = NSApp.mainMenu,
      let settings = bar.item(withTitle: "Conversation")?.submenu?.item(withTitle: "Settings…"),
      let application = bar.items.first?.submenu
    {
      settings.menu?.removeItem(settings)
      application.insertItem(settings, at: 0)
      application.insertItem(.separator(), at: 1)
    }
  }
  override func configure(_ window: NSWindow, at index: Int) {
    window.titleVisibility = .hidden
  }
}
