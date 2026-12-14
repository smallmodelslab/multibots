struct Editor: View {
  let dialog: Dialog
  @ObservedObject var store = app.store
  @State private var name = ""
  @State private var instructions = ""
  @State private var hue = 210
  @State private var hat = "cap"
  @State private var glasses = "none"
  @State private var server = ""
  @State private var members = Set<String>()
  @State private var saving = false
  @State private var createdGroup = ""
  @FocusState private var focused: Bool
  var group: Bool { dialog.kind == "group" }
  var editing: Bool { !dialog.item.uid.isEmpty }
  var fields: Row {
    [
      "name": name, "instructions": instructions, "hue": hue,
      "accessories": ["hat": hat, "glasses": glasses],
    ]
  }
  var body: some View {
    VStack(spacing: 15) {
      Text((editing ? "Edit " : "New ") + (group ? "Group" : "Bot")).font(.title2.bold())
      TextField(group ? "Group name (optional)" : "Name", text: $name).crossyField().focused(
        $focused)
      if group {
        List(store.bots.filter { store.team($0.uid) == nil }, id: \.uid) { bot in
          HStack {
            Toggle(
              "",
              isOn: Binding(
                get: { members.contains(bot.uid) },
                set: { on in
                  if on { members.insert(bot.uid) } else { members.remove(bot.uid) }
                })
            ).labelsHidden()
            Avatar(bot: bot, size: 34)
            Text(store.name(bot))
          }
        }.frame(height: 240)
        Text("Choose two to six bots.").foregroundStyle(.secondary)
      } else {
        HStack(spacing: 16) {
          Avatar(bot: fields, size: 98)
          VStack {
            Picker("Hat", selection: $hat) { ForEach(hats, id: \.self) { Text($0.capitalized) } }
            Picker("Glasses", selection: $glasses) {
              ForEach(spectacles, id: \.self) { Text($0.capitalized) }
            }
            Slider(
              value: Binding(get: { Double(hue) }, set: { hue = Int($0) }), in: 0...345, step: 15
            ) {
              Text("Color")
            }
            .tint(Color(hue: Double(hue) / 360, saturation: 0.8, brightness: 0.9))
          }
        }
        VStack(alignment: .leading) {
          Text("Instructions").fontWeight(.medium)
          TextEditor(text: $instructions).font(.body).scrollContentBackground(.hidden).padding(6)
            .frame(
              height: 122
            ).crossyGlass(radius: 12)
        }
        if editing {
          Picker("Run on", selection: $server) {
            Text("Any server").tag("")
            ForEach(store.hosts.filter { $0.flag("server") }, id: \.uid) { host in
              Text(host.str("name")).tag(host.uid)
            }
          }
        }
      }
      HStack {
        Spacer()
        Button("Cancel") { store.dialog = nil }.keyboardShortcut(.cancelAction)
        Button(editing ? "Save" : "Create", action: save).buttonStyle(.borderedProminent)
          .keyboardShortcut(.defaultAction)
          .disabled(
            group
              ? !(2...6).contains(members.count)
              : name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            reason: group ? "Select two to six bots." : "Enter a bot name."
          )
      }
    }.disabled(saving, reason: "Saving this conversation…").padding(22).frame(width: 416)
      .onAppear {
        let row = dialog.item
        focused = true
        guard editing else {
          hue = Int.random(in: 0..<24) * 15
          return
        }
        name = row.str("name")
        instructions = row.str("instructions")
        hue = row.num("hue")
        hat = row.appearance.str("hat")
        glasses = row.appearance.str("glasses")
        server = row.row("runsOn").uid
        members = Set(row.strings("members"))
      }
  }
  func save() {
    saving = true
    store.perform {
      defer { saving = false }
      var id = dialog.item.uid
      if group {
        if !createdGroup.isEmpty {
          id = createdGroup
        } else if !editing {
          guard
            let made = try await store.feature("groups", "create", ["members": Array(members)])
              as? Row
          else {
            throw CrossyChannel.Failure("The group could not be created.")
          }
          id = made.uid
          // Creation and naming are separate runtime operations.
          // A failed rename should be retried on the existing group.
          createdGroup = id
        }
        if editing || !name.isEmpty {
          try await store.feature(
            "groups", "change", ["groupId": id, "name": name, "members": Array(members)])
        }
      } else if editing {
        var update = fields
        update["botId"] = id
        if server != dialog.item.row("runsOn").uid {
          update["runsOn"] = NSNull()
          if let host = store.hosts.first(where: { $0.uid == server }) {
            update["runsOn"] = ["id": server, "name": host.str("name")]
          }
        }
        try await store.command("bot.update", update)
      } else {
        guard let bot = try await store.command("bot.create", fields) as? Row else {
          throw CrossyChannel.Failure("The bot could not be created.")
        }
        id = bot.uid
      }
      store.select(id)
      store.dialog = nil
    }
  }
}

struct ImportBot: View {
  @ObservedObject var store = app.store
  @State private var link = ""
  @State private var template = Row()
  @State private var pending = false
  @State private var token = UUID().uuidString
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Add Shared Bot").font(.title2.bold())
      TextField("Multibots link", text: $link).crossyField().onChange(of: link) { _ in
        template = [:]
        token = UUID().uuidString
      }
      if !template.isEmpty {
        Text(template.str("name")).font(.headline)
        ScrollView {
          Text(template.str("instructions")).textSelection(.enabled)
          ForEach(template.rows("routines").indices, id: \.self) { i in
            Text(template.rows("routines")[i].str("title"))
          }
        }.frame(maxHeight: 230)
      }
      HStack {
        Button("Cancel") { store.dialog = nil }.keyboardShortcut(.cancelAction)
        Spacer()
        Button(template.isEmpty ? "Preview" : "Add Bot") {
          pending = true
          store.perform {
            defer { pending = false }
            if template.isEmpty {
              guard let id = URL(string: link)?.lastPathComponent,
                id.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
                let found = try await store.feature("templates", "read", ["id": id]) as? Row
              else { throw CrossyChannel.Failure("This link is invalid or no longer shared.") }
              template = found
            } else {
              let result =
                try await store.feature("templates", "add", ["id": token, "template": template])
                as? Row
              if let result {
                store.select(result.uid)
                store.dialog = nil
              }
            }
          }
        }.buttonStyle(.borderedProminent).disabled(link.isEmpty, reason: "Paste a shared bot link.")
      }
    }.padding(22).frame(width: 440).disabled(pending, reason: "Loading the shared bot…")
  }
}
