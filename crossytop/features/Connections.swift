struct Connections: View {
  @ObservedObject var store = app.store
  @State private var catalog = [Row]()
  @State private var name = ""
  @State private var remote = true
  @State private var address = ""
  @State private var args = ""
  @State private var client = ""
  @State private var secret = ""
  @State private var header = ""
  @State private var value = ""
  @State private var redirect = ""
  @State private var busy = false
  var body: some View {
    Section("Connectors") {
      ForEach(catalog, id: \.uid) { item in
        let status = item.str("status")
        let operation =
          status == "connected" ? "disconnect" : status == "connecting" ? "cancel" : "connect"
        HStack {
          VStack(alignment: .leading) {
            Text(item.str("name"))
            if !item.str("problem").isEmpty {
              Text(item.str("problem")).foregroundStyle(.secondary)
            }
          }
          Spacer()
          Button(operation.capitalized) { update(operation, ["id": item.uid]) }
        }
        if status == "connecting" {
          SecureField("Redirect URL from the other computer", text: $redirect)
          Button("Finish") { update("finish", ["id": item.uid, "address": redirect]) }.disabled(
            redirect.isEmpty, reason: "Paste the redirect URL to finish connecting.")
        }
      }
      Button("Refresh") { update() }
    }.onAppear { update() }.disabled(busy, reason: "Updating connectors…")
    Section("Add Connector") {
      TextField("Name", text: $name)
      Picker("Server", selection: $remote) {
        Text("Remote").tag(true)
        Text("Local").tag(false)
      }
      TextField(remote ? "MCP server URL" : "Executable path", text: $address)
      if remote {
        TextField("Header name (optional)", text: $header)
        SecureField("Header value", text: $value)
        TextField("Client ID (optional)", text: $client)
        SecureField("Client secret", text: $secret)
      } else {
        TextField("One argument per line", text: $args, axis: .vertical).lineLimit(2...5)
        Text("This program runs on your computer. Only add commands you trust.").foregroundStyle(
          .secondary)
      }
      Button("Add and Connect") {
        if remote {
          let headers = header.isEmpty ? [] : [["name": header, "value": value]]
          update(
            "add",
            [
              "type": "remote", "name": name, "url": address, "clientId": client,
              "clientSecret": secret,
              "headers": headers,
            ])
        } else {
          update(
            "add",
            [
              "type": "command", "name": name, "command": address,
              "args": args.split(separator: "\n").map(String.init),
            ])
        }
      }.disabled(
        name.isEmpty || address.isEmpty,
        reason: remote ? "Enter a name and server URL." : "Enter a name and executable path.")
    }.disabled(busy, reason: "Updating connectors…")
  }
  func update(_ action: String = "", _ input: Row = [:]) {
    busy = true
    store.perform {
      defer { busy = false }
      if !action.isEmpty {
        let result = try await store.feature("connectors", action, input) as? Row ?? [:]
        let signIn = action == "add" ? result.row("signIn") : result
        if let url = URL(string: signIn.str("url")), url.scheme == "https" {
          NSWorkspace.shared.open(url)
        }
        if action == "add" {
          secret = ""
          value = ""
          name = ""
          address = ""
          args = ""
        }
        redirect = ""
      }
      catalog = try await store.feature("connectors", "list") as? [Row] ?? []
    }
  }
}

struct MemoryImport: View {
  @ObservedObject var store = app.store
  @State private var text = ""
  @State private var target = ""
  @State private var email = Row()
  @State private var name = ""
  var body: some View {
    Section("Memory") {
      Picker("Bot", selection: $target) {
        ForEach(store.bots.filter { store.team($0.uid) == nil }, id: \.uid) { bot in
          Text(bot.str("name")).tag(bot.uid)
        }
      }
      TextField("Paste memories from another assistant", text: $text, axis: .vertical).lineLimit(
        3...8)
      Button("Send to Bot") {
        let id = target
        let message =
          "Add this to your memory. It’s what another AI assistant knows about me:\n\n" + text
        store.perform {
          try await store.command("bot.send", ["botId": id, "text": message, "uploads": []])
          store.select(id)
          store.dialog = nil
        }
      }.disabled(text.isEmpty || target.isEmpty, reason: "Choose a bot and enter a memory.")
    }.onAppear { target = store.bots.first { store.team($0.uid) == nil }?.uid ?? "" }
    Section("Bot Email") {
      if email.isEmpty {
        Button("Check Address") {
          store.perform { email = try await store.feature("email", "state") as? Row ?? [:] }
        }
      } else if !email.str("address").isEmpty {
        Text(email.str("address")).textSelection(.enabled)
      } else if !email.str("error").isEmpty || !email.str("closed").isEmpty {
        Text(email.str("error") + email.str("closed"))
      } else {
        HStack {
          TextField("Name", text: $name)
          Text("@" + email.str("domain"))
        }
        Button("Claim Address") {
          store.perform {
            email = try await store.feature("email", "claim", ["name": name]) as? Row ?? [:]
          }
        }.disabled(name.isEmpty, reason: "Enter a name for the email address.")
      }
    }
  }
}
