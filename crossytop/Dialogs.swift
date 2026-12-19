typealias MultibotsSettings = CrossySettings
struct DialogHost: View {
  @ObservedObject var store = app.store
  var body: some View {
    Color.clear.sheet(item: $store.dialog) { dialog in
      Group {
        switch dialog.kind {
        case "new", "group": Editor(dialog: dialog)
        case "settings": Preferences()
        case "models": Preferences(tab: "Models")
        case "rules": Preferences(tab: "Rules")
        case "apps": Preferences(tab: "Apps")
        case "computers": Preferences(tab: "Computers")
        case "page": Report(item: dialog.item)
        case "import": ImportBot()
        case "vault": VaultRequest(item: dialog.item)
        case "outgoing": Outgoing(item: dialog.item)
        case "section", "team": Sharing(dialog: dialog)
        case "voice", "screen": CallView(dialog: dialog)
        case "delete", "message", "routine": ConfirmDeletion(dialog: dialog)
        default: EmptyView()
        }
      }.buttonStyle(.bordered)
    }
  }
}

extension Conversations {
  func deletion(_ row: Row) -> (action: String, detail: String) {
    guard let team = team(row.uid) else { return ("Delete", "This can’t be undone.") }
    if team.flag("gone") { return ("Remove", "This removes the bot from your list.") }
    if team.str("role") == "owner" {
      return ("Delete", "This permanently deletes the team bot and everyone’s chats with it.")
    }
    return ("Leave", "Leaving deletes your chat with this team bot.")
  }
}

struct ConfirmDeletion: View {
  let dialog: Dialog
  @ObservedObject var store = app.store
  var body: some View {
    let row = dialog.item
    let deletion = store.deletion(row)
    VStack(alignment: .leading, spacing: 16) {
      Text("\(deletion.action) \(row.uid.isEmpty ? dialog.kind : store.name(row))?").font(.headline)
      Text(deletion.detail)
      HStack {
        Spacer()
        Button("Cancel") { store.dialog = nil }.keyboardShortcut(.cancelAction)
        Button(deletion.action, role: .destructive) {
          store.perform {
            switch dialog.kind {
            case "message": try await store.command("message.delete", row)
            case "routine":
              try await store.feature(
                "triggers", "delete", ["routineId": row.str("routineId")], bot: row.str("botId"))
            default:
              if row.group {
                try await store.feature("groups", "delete", ["groupId": row.uid])
              } else {
                try await store.command("bot.delete", ["botId": row.uid])
              }
            }
            store.dialog = nil
          }
        }
      }
    }.padding(22).frame(width: 330)
  }
}
