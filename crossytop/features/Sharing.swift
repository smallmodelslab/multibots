struct Sharing: View {
  let dialog: Dialog
  @ObservedObject var store = app.store
  @State private var name = ""
  @State private var invite = ""
  @State private var key = ""
  @State private var instructions = ""
  @State private var link = ""
  @State private var join = false
  @State private var busy = false
  var body: some View {
    let row = dialog.item
    VStack(alignment: .leading, spacing: 12) {
      if dialog.kind == "section" {
        section
      } else if row.isEmpty {
        createTeam
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 12) { team }
            .frame(maxWidth: .infinity, alignment: .leading)
        }.frame(maxHeight: 460)
      }
      Button("Close") { store.dialog = nil }.keyboardShortcut(.cancelAction)
    }.padding(22).frame(width: 420).disabled(busy, reason: "Updating the team…")
  }
  @ViewBuilder var section: some View {
    let row = dialog.item
    Text("New Section").font(.title2.bold())
    TextField("Name", text: $name).crossyField()
    Button("Create") {
      let id = UUID().uuidString
      let now = Int(Date().timeIntervalSince1970 * 1000)
      let change: Row = [
        "sections": [id: ["name": name, "at": now, "createdAt": now] as Row],
        "moved": [row.uid: ["section": id, "at": now] as Row],
      ]
      store.perform {
        try await store.feature("roster", "change", change)
        store.dialog = nil
      }
    }.disabled(name.isEmpty, reason: "Enter a section name.").buttonStyle(.borderedProminent)
  }
  @ViewBuilder var createTeam: some View {
    Picker("Team Bot", selection: $join) {
      Text("Create").tag(false)
      Text("Join").tag(true)
    }.pickerStyle(.segmented)
    if join {
      TextField("Invitation link", text: $link).crossyField()
    } else {
      TextField("Bot name", text: $name).crossyField()
      TextField("Instructions", text: $instructions, axis: .vertical).lineLimit(2...6).crossyField()
      SecureField("Cloud invite", text: $invite).crossyField()
      SecureField("Anthropic API key", text: $key).crossyField()
    }
    Button(join ? "Join" : "Create") {
      submitTeam()
    }.buttonStyle(.borderedProminent).disabled(
      join ? link.isEmpty : (name.isEmpty || key.isEmpty || invite.isEmpty),
      reason: join
        ? "Paste an invitation link." : "Enter the bot name, cloud invite and Anthropic API key.")
  }
  func submitTeam() {
    busy = true
    store.perform {
      defer { busy = false }
      let bot: Row = [
        "name": name, "hue": 210, "instructions": instructions,
        "accessories": ["hat": "cap", "glasses": "none"],
      ]
      let fields: Row = [
        "bot": bot, "invite": invite, "key": key, "owner": store.state.str("user"),
        "timeZone": TimeZone.current.identifier,
      ]
      let request: Row = join ? ["link": link] : fields
      let result = try await store.feature("team", join ? "join" : "create", request)
      if let id = result as? String { store.select(id) }
      store.dialog = nil
    }
  }
  @ViewBuilder var team: some View {
    let row = dialog.item
    Text(row.str("name")).font(.title2.bold())
    Text("Shared by " + row.str("owner"))
    if row.str("role") == "owner" {
      TextField("New member’s name", text: $name).crossyField()
      Button("Create Invite Link") {
        store.perform {
          let member =
            try await store.feature(
              "team", "ask", ["id": row.uid, "path": "/owner/invite", "input": ["name": name]])
            as? Row
          link = member?.str("link") ?? ""
        }
      }.disabled(name.isEmpty, reason: "Enter the new member’s name.")
      if !link.isEmpty { Text(link).textSelection(.enabled) }
      ForEach(row.rows("members"), id: \.uid) { member in
        Text(member.str("name") + " " + member.str("link")).textSelection(.enabled)
      }
      let lessons = row.rows("lessons")
      ForEach(lessons.filter { $0.flag("waiting") }, id: \.uid) { lesson in
        VStack(alignment: .leading, spacing: 5) {
          Text("Suggested by " + lesson.str("by")).font(.headline)
          Text(lesson.str("text")).textSelection(.enabled)
          if let old = lessons.first(where: { $0.uid == lesson.str("replaces") }) {
            Text("Replaces “\(old.str("text"))”").foregroundStyle(.secondary).textSelection(
              .enabled)
          }
        }
        HStack {
          ForEach([true, false], id: \.self) { keep in
            Button(keep ? "Approve" : "Dismiss") {
              busy = true
              store.perform {
                defer { busy = false }
                try await store.feature(
                  "team", "ask",
                  [
                    "id": row.uid, "path": "/owner/review",
                    "input": ["id": lesson.uid, "keep": keep] as Row,
                  ])
                store.dialog = nil
              }
            }
          }
        }
      }
    }
  }
}
