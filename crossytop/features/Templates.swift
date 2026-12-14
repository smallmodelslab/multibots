struct TemplateContents: View {
  let preview: Row
  var body: some View {
    let template = preview.row("template")
    let starts = preview["starts"] as? [[String]] ?? []
    let appearance = template.row("appearance")
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Avatar(bot: ["accessories": appearance, "hue": appearance.num("hue")], size: 36)
        Text(template.str("name")).font(.headline)
      }
      if !template.str("instructions").isEmpty { Text(template.str("instructions")) }
      ForEach(template.rows("routines").indices, id: \.self) { index in
        let routine = template.rows("routines")[index]
        VStack(alignment: .leading, spacing: 4) {
          Text(routine.str("title")).fontWeight(.medium)
          if starts.indices.contains(index) {
            Text(starts[index].joined(separator: "\n")).foregroundStyle(.secondary)
          }
          Text(routine.str("instructions"))
        }
      }
      ForEach(template.rows("skills").indices, id: \.self) { index in
        let skill = template.rows("skills")[index]
        DisclosureGroup {
          Text(skill.str("content")).frame(maxWidth: .infinity, alignment: .leading)
        } label: {
          VStack(alignment: .leading) {
            Text(skill.str("name")).fontWeight(.medium)
            Text(skill.str("description")).foregroundStyle(.secondary)
          }
        }
      }
    }.textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct ShareCopy: View {
  let bot: String
  let message: String
  let card: Row
  @ObservedObject private var store = app.store
  @State private var busy = false
  @State private var stopping = false

  private func decide(_ choice: String) {
    guard !busy else { return }
    busy = true
    store.perform {
      defer { busy = false }
      try await store.command(
        "card.decide",
        [
          "botId": bot, "messageId": message, "cardId": card.uid, "choice": choice,
        ])
    }
  }

  var body: some View {
    let data = card.row("data")
    let leaks = data.rows("leaks")
    if card.str("state") == "waiting" {
      VStack(alignment: .leading, spacing: 10) {
        Text("Anyone with the link can see this copy.").fontWeight(.medium)
        TemplateContents(preview: [
          "template": data.row("template"), "starts": card["starts"] ?? [],
        ])
        ForEach(leaks.indices, id: \.self) { i in
          let leak = leaks[i]
          Text("\(leak.str("what")) in \(leak.str("where"))\n\(leak.str("excerpt"))")
            .foregroundStyle(.orange).textSelection(.enabled)
        }
        HStack {
          Button("Cancel") { decide("cancel") }
          if !leaks.isEmpty { Button("Check Again") { decide("check") } }
          let verb = data.flag("update") ? "Update" : "Share"
          Button(leaks.isEmpty ? verb : verb + " Anyway") { decide("publish") }
        }
      }.disabled(busy, reason: "Updating the shared copy…")
    } else if !data.str("link").isEmpty && !data.flag("off") {
      Button("Stop Sharing…") { stopping = true }
        .disabled(busy, reason: "Turning off the shared link…")
        .confirmationDialog(
          "Turn off this bot’s shared link?", isPresented: $stopping, titleVisibility: .visible
        ) {
          Button("Stop Sharing", role: .destructive) {
            busy = true
            store.perform {
              defer { busy = false }
              try await store.feature("templates", "remove", bot: bot)
            }
          }
        }
    }
  }
}

struct ImportBot: View {
  @ObservedObject var store = app.store
  @State private var link = ""
  @State private var preview = Row()
  private var template: Row { preview.row("template") }
  @State private var pending = false
  @State private var token = UUID().uuidString
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Add Shared Bot").font(.title2.bold())
      TextField("Multibots link", text: $link).crossyField().onChange(of: link) { _ in
        preview = [:]
        token = UUID().uuidString
      }
      if !template.isEmpty {
        ScrollView { TemplateContents(preview: preview) }.frame(maxHeight: 280)
        if !template.rows("routines").isEmpty {
          Text("Routines start paused. Turn them on in Details.").foregroundStyle(.secondary)
        }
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
              preview = found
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
