struct Vault: View {
  @ObservedObject var store = app.store
  @State private var entries = Row()
  @State private var kind = "Login"
  @State private var values = [String: String]()
  @State private var removing = false
  private var keys: [String] {
    switch kind {
    case "Login": return ["website", "username", "password", "hint"]
    case "Secret": return ["name", "value", "description"]
    default:
      return [
        "nickname", "first_name", "last_name", "email", "phone", "company", "address_line_1",
        "address_line_2",
        "city", "region", "postal_code", "country", "hint",
      ]
    }
  }
  var body: some View {
    Section {
      Picker("Vault", selection: $kind) {
        Text("Logins").tag("Login")
        Text("Contacts").tag("Contact")
        Text("Secrets").tag("Secret")
      }.pickerStyle(.segmented).labelsHidden().onChange(of: kind) { _ in values = [:] }
      ForEach(entries.rows(kind.lowercased() + "s"), id: \.uid) { row in
        Button {
          values = row.compactMapValues { $0 as? String }
        } label: {
          Label(
            row.str(keys[0]) + (kind == "Login" ? " · " + row.str("username") : ""),
            systemImage: "key")
        }
      }
    }.onAppear { load() }
    Section((values["id"] == nil ? "New " : "Edit ") + kind) {
      ForEach(keys, id: \.self) { key in
        let label = key.replacingOccurrences(of: "_", with: " ").capitalized
        let text = Binding(get: { values[key] ?? "" }, set: { values[key] = $0 })
        if key == "password" || key == "value" {
          SecureField(label + (values["id"] == nil ? "" : " (leave blank to keep)"), text: text)
        } else {
          TextField(label, text: text)
        }
      }
      HStack {
        Button("Save") {
          var input = values
          for key in keys {
            if ["password", "value"].contains(key) && (input[key] ?? "").isEmpty {
              input[key] = nil
            } else if input[key] == nil {
              input[key] = ""
            }
          }
          load("save" + kind, input)
        }.disabled((values[keys[0]] ?? "").isEmpty, reason: "Enter the \(keys[0]) first.")
        if let id = values["id"] {
          Button("New") { values = [:] }
          Button("Remove…", role: .destructive) { removing = true }
            .confirmationDialog("Remove this vault entry?", isPresented: $removing) {
              Button("Remove", role: .destructive) { load("remove", ["id": id]) }
            }
        }
      }
    }
  }
  func load(_ operation: String? = nil, _ input: Row = [:]) {
    store.perform {
      if let operation {
        try await store.feature("vault", operation, input)
        values = [:]
      }
      entries = try await store.feature("vault", "list") as? Row ?? [:]
    }
  }
}

struct VaultRequest: View {
  let item: Row
  @ObservedObject var store = app.store
  @State private var answers = [Int: String]()
  @State private var save = false
  @State private var busy = false
  var card: Row { item.row("card") }
  var data: Row { card.row("data") }
  var secret: Bool { card.str("kind") == "secret" }

  private var unavailable: String? {
    if secret { return (answers[0] ?? "").isEmpty ? "Enter a secret value." : nil }
    let server = data.row("server")
    guard store.hosts.contains(where: { $0.uid == server.uid && $0.flag("online") }) else {
      return "Reconnect \(server.str("name")) to fill this form."
    }
    if data.row("item").isEmpty {
      for (index, field) in data.rows("fields").enumerated()
      where (answers[index] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return "Enter \(field.str("label"))."
      }
    }
    return nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(secret ? data.str("name") : data.str("where")).font(.title2.bold())
      if !data.str("why").isEmpty { Text(data.str("why")) }
      if secret {
        Text(data.str("description"))
        SecureField("Value", text: answer(0)).crossyField()
      } else {
        let place = data.row("place")
        if place.str("kind") == "tab" {
          LabeledContent("Website", value: place.str("origin")).textSelection(.enabled)
        } else {
          LabeledContent("App", value: place.str("app"))
          if !place.str("computer").isEmpty {
            LabeledContent("Computer", value: place.str("computer"))
          }
        }
        LabeledContent("Server", value: data.row("server").str("name"))
        if place.flag("submit") {
          Text("The form will also be submitted.").foregroundStyle(.orange)
        }
        if !data.row("item").isEmpty {
          LabeledContent("Vault item", value: data.row("item").str("name"))
          if place.str("kind") == "app" {
            Text(
              "Check the website in the app before filling. Multibots can’t verify which site the app is showing."
            )
            .fixedSize(horizontal: false, vertical: true)
          }
        } else {
          ForEach(data.rows("fields").indices, id: \.self) { i in
            let field = data.rows("fields")[i]
            if ["password", "code", "other"].contains(field.str("kind")) {
              SecureField(field.str("label"), text: answer(i)).crossyField()
            } else {
              TextField(field.str("label"), text: answer(i)).crossyField()
            }
          }
          if !data.str("saves").isEmpty { Toggle("Save to Vault", isOn: $save) }
        }
      }
      HStack {
        Button("Cancel") { store.dialog = nil }.keyboardShortcut(.cancelAction)
        Spacer()
        Button("Decline") { decide("dismiss") }
        Button(secret ? "Save" : "Fill") { decide(secret ? "save" : "fill") }.buttonStyle(
          .borderedProminent
        )
        .disabled(unavailable != nil, reason: unavailable ?? "")
      }
    }.padding(22).frame(width: 450).disabled(busy, reason: "Applying your decision…")
  }
  func answer(_ i: Int) -> Binding<String> {
    Binding(get: { answers[i] ?? "" }, set: { answers[i] = $0 })
  }
  func decide(_ choice: String) {
    var input = Row()
    if choice == "save" { input["value"] = answers[0] ?? "" }
    if choice == "fill" && data.row("item").isEmpty {
      input["values"] = data.rows("fields").indices.map { answers[$0] ?? "" }
      input["save"] = save
    }
    busy = true
    store.perform {
      defer { busy = false }
      try await store.command(
        "card.decide",
        [
          "botId": item.uid, "messageId": item.str("messageId"), "cardId": card.uid,
          "choice": choice,
          "input": input,
        ])
      store.dialog = nil
    }
  }
}
