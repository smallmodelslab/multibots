let hats = ["none", "beanie", "cap", "top-hat", "party"]
let spectacles = ["none", "round", "square", "sunglasses"]
extension Dictionary where Key == String, Value == Any {
  var appearance: Row {
    let seed = uid.unicodeScalars.reduce(UInt32(2_166_136_261)) { ($0 ^ $1.value) &* 16_777_619 }
    return self["accessories"] as? Row ?? [
      "hat": hats[Int(seed % 5)], "glasses": spectacles[Int((seed >> 8) % 4)],
    ]
  }
}
struct Avatar: View {
  let bot: Row
  var size: CGFloat = 42
  var body: some View {
    let hue = ((bot.num("hue") + 7) / 15 * 15) % 360
    let file = "\(hue)-\(bot.appearance.str("hat"))-\(bot.appearance.str("glasses"))"
    Group {
      if bot.group {
        Image(systemName: "person.3.fill").font(.title2).foregroundStyle(.tint)
      } else if let url = Bundle.main.url(
        forResource: file, withExtension: "png", subdirectory: "avatars"),
        let image = NSImage(contentsOf: url)
      {
        Image(nsImage: image).resizable().interpolation(.high)
      } else {
        Image(systemName: "face.smiling")
      }
    }.frame(width: size, height: size).accessibilityHidden(true)
  }
}

struct Portrait: View {
  let bot: Row
  var size: CGFloat
  var body: some View {
    ZStack {
      Circle().fill(
        Color(hue: Double(bot.num("hue")) / 360, saturation: 0.55, brightness: 0.92).opacity(0.21))
      if bot.group {
        let members = app.store.members(bot)
        if members.isEmpty { Avatar(bot: bot, size: size * 0.7) }
        ForEach(Array(members.prefix(2).enumerated()), id: \.element.uid) { index, member in
          Avatar(bot: member, size: size * 0.58)
            .offset(x: size * (index == 0 ? -0.15 : 0.15), y: size * (index == 0 ? -0.13 : 0.13))
        }
      } else {
        Avatar(bot: bot, size: size * 0.8)
      }
    }.frame(width: size, height: size).accessibilityHidden(true)
  }
}

struct ComposeMenuView: View {
  @ObservedObject var store = app.store
  var body: some View {
    Menu {
      Button("New Bot…") { store.action("new") }
      Button("New Group…") { store.action("group") }
        .disabled(store.newGroupHold != nil, reason: store.newGroupHold ?? "")
      Button("Add Shared Bot…") { store.action("import") }
      Button("Team Bots…") { store.action("team") }
    } label: {
      Image(systemName: "square.and.pencil")
    }.menuIndicator(.hidden)
      .help("New Conversation").accessibilityLabel("New Conversation")
  }
}

struct RosterView: View {
  @ObservedObject var store = app.store
  @State private var query = ""
  @State private var found = Row()
  @State private var loadedQuery = ""
  @FocusState private var focused: Bool

  var matches: [Row] {
    (store.bots + store.groups).filter {
      query.isEmpty || store.name($0).localizedCaseInsensitiveContains(query)
    }.sorted {
      max($0.num("createdAt"), $0.row("last").num("at"))
        > max($1.num("createdAt"), $1.row("last").num("at"))
    }
  }
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 6) {
        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        TextField("Search", text: $query).textFieldStyle(.plain).focused($focused)
          .onExitCommand {
            query = ""
            focused = false
          }
        if !query.isEmpty {
          Button {
            query = ""
          } label: {
            Image(systemName: "xmark.circle.fill")
          }
          .buttonStyle(.plain).accessibilityLabel("Clear Search")
        }
      }.padding(.horizontal, 11).frame(height: 30)
        .background(Color.primary.opacity(0.065), in: Capsule())
        .padding(.horizontal, 11).padding(.vertical, 9)
      let filtered = matches
      let visible = filtered.filter { !store.hidden($0.uid) }
      let hidden = filtered.filter { store.hidden($0.uid) }
      let pins = visible.filter(\.pinned).sorted { $0.num("pinnedAt") < $1.num("pinnedAt") }
      let sections = store.roster.row("sections").keys.sorted().filter {
        !store.roster.row("sections").row($0).flag("gone")
      }
      ScrollViewReader { scroll in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 2) {
            if !pins.isEmpty {
              LazyVGrid(
                columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 3), spacing: 4
              ) {
                ForEach(pins, id: \.uid) { bot in
                  conversation(bot, pin: true)
                }
              }.padding(.bottom, 9)
            }
            ForEach(sections, id: \.self) { key in
              let members = visible.filter {
                !$0.pinned && store.roster.row("moved").row($0.uid).str("section") == key
              }
              if !members.isEmpty {
                heading(store.roster.row("sections").row(key).str("name"))
                rows(members)
              }
            }
            rows(
              visible.filter {
                !$0.pinned
                  && !sections.contains(store.roster.row("moved").row($0.uid).str("section"))
              })
            if !hidden.isEmpty { DisclosureGroup("Hidden") { rows(hidden) }.padding(6) }
            if !query.isEmpty { searchResults }
          }.padding(.horizontal, 8).padding(.bottom, 12)
        }.onChange(of: store.selected) { id in scroll.scrollTo(id) }
      }
    }
    .onChange(of: store.searchFocus) { _ in focused = true }
    .task(id: query) {
      found = [:]
      loadedQuery = ""
      guard !query.isEmpty, store.supports("search") else { return }
      do {
        try await Task.sleep(nanoseconds: 200_000_000)
        let value = try await store.feature("search", "find", ["query": query])
        if !Task.isCancelled {
          found = value as? Row ?? [:]
          loadedQuery = query
        }
      } catch { if !Task.isCancelled { store.show(error) } }
    }
  }
  func heading(_ label: String) -> some View {
    Text(label).font(.callout.weight(.semibold)).foregroundStyle(.secondary).padding(.leading, 8)
      .padding(.top, 8)
  }
  @ViewBuilder var searchResults: some View {
    ForEach(["messages", "links", "files", "routines"], id: \.self) { key in
      let results = found.rows(key)
      if !results.isEmpty {
        heading(key.capitalized)
        ForEach(results.indices, id: \.self) { index in
          let hit = results[index]
          Button {
            store.select(hit.str("botId"), message: hit.str("messageId"))
            if hit.str("messageId").isEmpty {
              store.inspectorTab = key == "routines" ? .activity : .library
              app.model.v_inspector = true
            }
            query = ""
          } label: {
            VStack(alignment: .leading) {
              Text(store.bots.first { $0.uid == hit.str("botId") }?.str("name") ?? "").bold()
              Text(hit.str("text") + hit.str("title") + hit.str("path") + hit.str("url"))
                .lineLimit(2).foregroundStyle(.secondary)
            }.padding(8).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
          }.buttonStyle(.plain)
        }
      }
    }
    let reached = found.row("reached")
    let cursors = ["links", "messages"].map { reached[$0] as? Int }
    if loadedQuery == query && cursors.contains(where: { $0 != nil }) {
      NextPage {
        let search = query
        let result =
          try await store.feature("search", "older", ["query": search, "reached": reached]) as? Row
          ?? [:]
        guard !Task.isCancelled, loadedQuery == search, query == search else { return }
        let links = found.rows("links")
        func key(_ row: Row) -> String { row.str("botId") + " " + row.str("url") }
        let existing = Set(links.map(key))
        found["links"] = links + result.rows("links").filter { !existing.contains(key($0)) }
        found["messages"] = found.rows("messages") + result.rows("messages")
        found["reached"] = result["reached"]
      }.id(cursors)
    }
  }
  func rows(_ list: [Row]) -> some View {
    ForEach(list, id: \.uid) { bot in conversation(bot, pin: false) }
  }
  func time(_ value: Int) -> String {
    let date = Date(timeIntervalSince1970: Double(value) / 1000)
    let calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    return date.formatted(date: .numeric, time: .omitted)
  }
  private func preview(_ bot: Row) -> String {
    let last = bot.row("last")
    if last.isEmpty { return bot.group ? "Group chat" : "Start a conversation" }
    let body = String(last.excerpt.messageText.characters)
    if let draft = last["draft"] as? Row { return "iMessage to \(draft.str("to")) · \(body)" }
    if let sender = last["from"] as? Row { return "\(sender.str("name")) · \(body)" }
    if let recipient = last["to"] as? Row { return "To \(recipient.str("name")) · \(body)" }
    return body.isEmpty ? "Message" : body
  }
  func conversation(_ bot: Row, pin: Bool) -> some View {
    let selected = store.selected == bot.uid
    let last = bot.row("last")
    let indicator = Group {
      if !store.writers(in: bot).isEmpty {
        ProgressView().controlSize(.mini)
      } else if bot.num("waiting") + bot.num("drafts") > 0 {
        Image(systemName: "exclamationmark.bubble.fill").accessibilityLabel("Decision needed")
      } else if store.unread(bot) {
        Circle().fill(selected ? Color.white : .blue).frame(width: 8, height: 8).accessibilityLabel(
          "Unread")
      }
    }
    return Button {
      if !selected || !app.model.v_board.isEmpty {
        store.select(bot.uid)
        store.markSeen(bot)
      }
      if !query.isEmpty { query = "" }
    } label: {
      Group {
        if pin {
          VStack(spacing: 4) {
            Portrait(bot: bot, size: 60).overlay(alignment: .topTrailing) { indicator }
            Text(store.name(bot)).font(.callout.weight(.medium)).lineLimit(1)
          }.padding(.vertical, 7).frame(maxWidth: .infinity)
        } else {
          HStack(spacing: 9) {
            Portrait(bot: bot, size: 42).overlay(alignment: .topLeading) { indicator }
            VStack(alignment: .leading, spacing: 2) {
              HStack(spacing: 4) {
                Text(store.name(bot)).fontWeight(.semibold).lineLimit(1)
                Spacer(minLength: 0)
                if last.num("at") > 0 {
                  Text(time(last.num("at"))).font(.caption).opacity(0.75).lineLimit(1)
                }
              }
              Text(preview(bot))
                .lineLimit(2).font(.callout).opacity(selected ? 0.9 : 0.62)
            }
          }.padding(9)
        }
      }.foregroundStyle(selected ? Color.white : .primary)
        .background(
          selected ? Color(nsColor: .controlAccentColor) : .clear,
          in: RoundedRectangle(cornerRadius: 10)
        )
        .contentShape(Rectangle())
    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
      .contextMenu { actions(bot) }.id(bot.uid)
  }
  @ViewBuilder func actions(_ bot: Row) -> some View {
    Button("Edit…") { store.edit(bot) }
    if !bot.group {
      Button(bot.pinned ? "Unpin" : "Pin") {
        store.perform {
          try await store.command("bot.update", ["botId": bot.uid, "pinned": !bot.pinned])
        }
      }
      Button(store.unread(bot) ? "Mark as Read" : "Mark as Unread") {
        store.markSeen(bot, unread: !store.unread(bot))
      }
      Button(store.hidden(bot.uid) ? "Show" : "Hide") {
        store.organize("hidden", bot.uid, "hidden", !store.hidden(bot.uid))
      }
      Menu("Move to Section") {
        Button("New Section…") { store.dialog = Dialog("section", bot) }
        Button("None") { store.organize("moved", bot.uid, "section", NSNull()) }
        ForEach(store.roster.row("sections").keys.sorted(), id: \.self) { key in
          let section = store.roster.row("sections").row(key)
          if !section.flag("gone") {
            Button(section.str("name")) { store.organize("moved", bot.uid, "section", key) }
          }
        }
      }
      let on = store.notifications.row(bot.uid)["on"] as? Bool ?? true
      Button(on ? "Mute Notifications" : "Unmute Notifications") {
        store.perform {
          try await store.feature("notifications", "turn", ["botId": bot.uid, "on": !on])
        }
      }
      if store.team(bot.uid) == nil {
        let duplicate = store.featureHold("newbots", for: bot)
        Button("Duplicate") {
          store.perform {
            let made = try await store.feature("newbots", "duplicate", bot: bot.uid) as? Row
            if let copy = made?.row("bot"), !copy.uid.isEmpty { store.select(copy.uid) }
          }
        }.disabled(duplicate != nil, reason: duplicate ?? "")
        let share = store.featureHold("templates", for: bot)
        Button("Share a Copy…") { store.share(bot) }.disabled(share != nil, reason: share ?? "")
        let primary = store.featureHold("primary", for: bot)
        Button("Make Primary") {
          store.perform { try await store.feature("primary", "pick", bot: bot.uid) }
        }.disabled(primary != nil, reason: primary ?? "")
      }
    }
    Divider()
    Button(store.deletion(bot).action + "…", role: .destructive) {
      store.dialog = Dialog("delete", bot)
    }
  }
}
