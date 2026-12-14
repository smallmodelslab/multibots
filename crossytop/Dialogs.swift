struct DialogHost: View {
  @ObservedObject var store = app.store
  var body: some View {
    Color.clear.sheet(item: $store.dialog) { dialog in
      Group {
        switch dialog.kind {
        case "new", "group": Editor(dialog: dialog)
        case "settings": Preferences()
        case "rules": Preferences(tab: "Rules")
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

struct ConfirmDeletion: View {
  let dialog: Dialog
  @ObservedObject var store = app.store
  var body: some View {
    let row = dialog.item
    VStack(alignment: .leading, spacing: 16) {
      Text("Delete \(row.uid.isEmpty ? dialog.kind : store.name(row))?").font(.headline)
      Text("This can’t be undone.")
      HStack {
        Spacer()
        Button("Cancel") { store.dialog = nil }.keyboardShortcut(.cancelAction)
        Button("Delete", role: .destructive) {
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
