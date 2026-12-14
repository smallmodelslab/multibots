struct Editor: View {
  let dialog: Dialog
  @ObservedObject var store = app.store
  @State private var name = ""
  @State private var instructions = ""
  @State private var hue = 210
  @State private var hat = "cap"
  @State private var glasses = "none"
  @State private var server = ""
  @State private var members = [String]()
  @State private var savedMembers = [String]()
  @State private var saving = false
  @State private var createdGroup = ""
  @FocusState private var focused: Bool
  var group: Bool { dialog.kind == "group" }
  var editing: Bool { !dialog.item.uid.isEmpty }
  var eligible: [Row] { store.bots.filter { store.team($0.uid) == nil } }
  var memberIds: [String] {
    let available = Set(eligible.map(\.uid))
    return members.filter { available.contains($0) }
  }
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
        List(eligible, id: \.uid) { bot in
          HStack {
            Toggle(
              "",
              isOn: Binding(
                get: { members.contains(bot.uid) },
                set: { on in
                  if on { members.append(bot.uid) } else { members.removeAll { $0 == bot.uid } }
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
              ? (!editing || memberIds != savedMembers) && !(2...6).contains(memberIds.count)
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
        members = row.strings("members")
        savedMembers = memberIds
      }
  }
  func save() {
    saving = true
    store.perform {
      defer { saving = false }
      var id = dialog.item.uid
      if group {
        let selection = memberIds
        if !createdGroup.isEmpty {
          id = createdGroup
        } else if !editing {
          guard
            let made = try await store.feature("groups", "create", ["members": selection])
              as? Row
          else {
            throw CrossyChannel.Failure("The group could not be created.")
          }
          id = made.uid
          // Creation and naming are separate runtime operations.
          // A failed rename should be retried on the existing group.
          createdGroup = id
          savedMembers = selection
        }
        if editing || !name.isEmpty || selection != savedMembers {
          var changes: Row = ["groupId": id, "name": name]
          if selection != savedMembers { changes["members"] = selection }
          try await store.feature("groups", "change", changes)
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
