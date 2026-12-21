struct Preferences: View {
  @AppStorage("notifications") private var notify = false
  @ObservedObject var store = app.store
  @State private var tab: String
  init(tab: String = "Accounts") { _tab = State(initialValue: tab) }
  @State private var code = ""
  @State private var invite = ""
  @State private var cloudKey = ""
  @State private var confirmServer = false
  @State private var confirmCloud = false
  @State private var compt = ""
  @State private var query = ""
  @State private var plugins = [Row]()
  @State private var cursor: String?
  @State private var catalogRevision = 0
  @State private var recipes = [Row]()
  @State private var approvals = Row()
  @State private var reviewing = false
  @State private var rule = ""
  @State private var ask = true
  var local: Row { store.hosts.first { $0.flag("self") } ?? [:] }
  func call(_ method: String, _ args: [Any] = []) {
    store.perform { try await store.rpc(method, args) }
  }
  var body: some View {
    let accounts = ["chatgpt", "grok"].map { store.state.row($0) }.filter { $0.flag("signedIn") }
    let emails = Set(accounts.map { $0.str("email") }.filter { !$0.isEmpty })
    VStack(spacing: 0) {
      MultibotsSettings(
        items: ["Accounts", "Models", "Computers", "Apps", "Vault", "Rules", "General"],
        selection: $tab,
        systemImages: ["person", "sparkles", "desktopcomputer", "square.grid.2x2.fill",
                       "lock.fill", "checkmark.shield.fill", "gearshape.fill"],
        accountName: "ChatGPT and Grok", email: emails.count == 1 && accounts.allSatisfy({ !$0.str("email").isEmpty }) ? (emails.first ?? "") : ""
      ) {
        switch tab {
        case "Accounts": ModelAccounts()
        case "Models": Models()
        case "Computers": computers
        case "Apps": apps
        case "Vault": Vault()
        case "Rules": rules
        default: general
        }
      }
      HStack {
        Link("Report a problem", destination: URL(string: "https://logs.wrkrsh.com/report/multibots")!)
        Spacer()
        Button("Done") { store.dialog = nil }.keyboardShortcut(.cancelAction).buttonStyle(
          .borderedProminent)
      }.padding(14)
    }.frame(width: 780, height: 560)
  }
  private var keepCloud: String? {
    if store.state.str("cloud") == "offline" {
      return "Multibots Cloud is offline. Try again when it’s reachable."
    }
    if !store.hosts.contains(where: { $0.flag("server") && !$0.flag("cloud") }) {
      return "Turn on server mode on one of your computers first so it can keep your bots."
    }
    return nil
  }

  private func updateComputers(_ change: @escaping @MainActor () async throws -> Void) {
    guard !store.updatingComputers else { return }
    store.updatingComputers = true
    store.perform {
      defer { store.updatingComputers = false }
      try await change()
    }
  }
  private func setServer(_ on: Bool) {
    updateComputers { try await store.rpc("setServer", [on]) }
  }
  @ViewBuilder var computers: some View {
    Section("Computers") {
      Toggle(
        "Use this Mac as a server",
        isOn: Binding(
          get: { local.flag("server") },
          set: { on in
            if on { setServer(true) } else { confirmServer = true }
          })
      )
      .confirmationDialog(
        "Turn off server mode?", isPresented: $confirmServer, titleVisibility: .visible
      ) {
        Button("Turn Off", role: .destructive) { setServer(false) }
      } message: {
        Text(
          "This Mac stops running bots and removes its local copies once your other servers have them."
        )
      }
      ForEach(store.hosts, id: \.uid) { host in
        if host.str("screen") == "ready" {
          Button("View " + host.str("name")) { store.dialog = Dialog("screen", host) }
        }
        LabeledContent(
          host.str("name"),
          value: host.flag("online") ? (host.flag("server") ? "Server" : "Client") : "Offline")
      }
      LabeledContent("Tailscale", value: store.state.str("tailscale").capitalized)
      LabeledContent("Pairing code") {
        Text(store.state.row("pairing").str("code")).textSelection(.enabled).monospaced()
      }
      HStack {
        TextField("Code from another computer", text: $code)
        Button("Pair") {
          updateComputers {
            try await store.rpc("pair", [code])
            code = ""
          }
        }
        .disabled(code.isEmpty, reason: "Enter the pairing code from your other computer.")
      }
    }.disabled(store.updatingComputers, reason: "Updating your computers…")
    Section("Multibots Cloud · " + store.state.str("cloud")) {
      let off = store.state.str("cloud") == "off"
      if off { TextField("Invite", text: $invite) }
      SecureField("Anthropic API key", text: $cloudKey)
      HStack {
        Button(off ? "Turn On" : "Change Key") {
          updateComputers {
            if off {
              try await store.rpc("turnOnCloud", [invite, cloudKey])
            } else {
              try await store.rpc("changeCloudKey", [cloudKey])
            }
            cloudKey = ""
            invite = ""
          }
        }.disabled(
          cloudKey.isEmpty || (off && invite.isEmpty),
          reason: off ? "Enter an invite and API key." : "Enter the new API key.")
        if !off {
          Button("Turn Off…") { confirmCloud = true }
            .disabled(keepCloud != nil, reason: keepCloud ?? "")
            .confirmationDialog(
              "Turn off Multibots Cloud?", isPresented: $confirmCloud, titleVisibility: .visible
            ) {
              Button("Turn Off", role: .destructive) {
                updateComputers {
                  if let reason = keepCloud { throw CrossyChannel.Failure(reason) }
                  try await store.rpc("turnOffCloud")
                }
              }
            } message: {
              Text(
                "This affects all paired computers. Once a computer has every bot, Multibots Cloud deletes its copies and any files over 10 MB created there. Those files may exist only in the cloud."
              )
            }
        }
      }
      if !off, let reason = keepCloud { Text(reason).foregroundStyle(.secondary) }
    }.disabled(store.updatingComputers, reason: "Updating your computers…")
    if store.updatingComputers { ProgressView("Updating your computers…").controlSize(.small) }
  }
  @ViewBuilder var general: some View {
    Toggle(
      "Notify me of new messages",
      isOn: Binding(
        get: { notify },
        set: { on in
          if on {
            store.perform {
              notify = try await UNUserNotificationCenter.current().requestAuthorization(options: [
                .alert, .sound, .badge,
              ])
              if !notify {
                throw CrossyChannel.Failure("Allow Multibots in System Settings → Notifications.")
              }
            }
          } else {
            notify = false
          }
        }))
    MemoryImport()
    Section("Connections") {
      let linked = !store.state.row("multiwork").row("linked").isEmpty
      Button(linked ? "Unlink Multiwork" : "Link Multiwork…") {
        call(linked ? "unlinkMultiwork" : "linkMultiwork")
      }
      Button("Sign In to Multidesktop…") { call("signInMultidesktop") }
      Button("Allow Screen Access…") { call("allowScreen") }
      Button("Allow Messages…") { call("allowImessage") }
      Button("Set Up Chrome…") {
        store.perform {
          if let path = try await store.rpc("setUpChrome") as? String {
            NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: path)
          }
        }
      }
    }
    Section("Import") {
      Button("Find Grok Bots") {
        store.perform { recipes = try await store.rpc("grokBots") as? [Row] ?? [] }
      }
      ForEach(recipes.indices, id: \.self) { i in
        Button("Import " + recipes[i].row("profile").str("name")) {
          let recipe = recipes[i]
          store.perform {
            try await store.command("bot.import", ["recipe": recipe, "hue": i * 45 % 360])
          }
        }
      }
    }
    Toggle(
      "Share usage analytics",
      isOn: Binding(get: { store.state.flag("analytics") }, set: { call("setAnalytics", [$0]) }))
  }
  @ViewBuilder var apps: some View {
    Connections()
    Section("Composio") {
      SecureField("API key", text: $compt)
      Button("Save Key") {
        call("setComposioKey", [compt])
        compt = ""
      }.disabled(compt.isEmpty, reason: "Enter a Composio API key.")
      if store.state.row("plugins").flag("composio") {
        Button("Remove Key") { call("setComposioKey", [""]) }
      }
    }
    if store.state.row("plugins").flag("composio") {
      Section("Apps") {
        TextField("Search apps", text: $query)
        ForEach(plugins.indices, id: \.self) { i in
          let plugin = plugins[i]
          let on = plugin.str("status") == "connected"
          LabeledContent(plugin.str("name")) {
            Button(on ? "Disconnect" : "Connect…") {
              store.perform {
                try await store.rpc(on ? "disconnectPlugin" : "connectPlugin", [plugin.str("slug")])
                catalogRevision += 1
              }
            }
          }
        }
        if let cursor { NextPage { try await load(cursor) }.id(cursor) }
      }.task(id: AppQuery(text: query, revision: catalogRevision)) {
        plugins = []
        cursor = nil
        do {
          if !query.isEmpty { try await Task.sleep(nanoseconds: 200_000_000) }
          try await load(nil)
        } catch { if !Task.isCancelled { store.show(error) } }
      }
      .onChange(of: store.state.row("plugins").strings("connecting")) { _ in catalogRevision += 1 }
    }
  }

  private struct AppQuery: Equatable {
    let text: String
    let revision: Int
  }

  func load(_ next: String?) async throws {
    let search = query
    let revision = catalogRevision
    let request: Row = ["search": search, "connected": false, "cursor": (next as Any?) ?? NSNull()]
    guard let page = try await store.rpc("plugins", [request]) as? Row else {
      throw CrossyChannel.Failure("The app catalog returned an invalid list.")
    }
    guard !Task.isCancelled, search == query, revision == catalogRevision, cursor == next else {
      return
    }
    plugins = (next == nil ? [] : plugins) + page.rows("plugins")
    cursor = page["cursor"] as? String
  }
  func review(_ method: String = "", _ input: Row = [:]) {
    reviewing = true
    store.perform {
      defer { reviewing = false }
      if !method.isEmpty { try await store.feature("approvals", method, input) }
      approvals = try await store.feature("approvals", "settings") as? Row ?? [:]
    }
  }
  @ViewBuilder var rules: some View {
    Section("Review actions") {
      Toggle(
        "Automatic review",
        isOn: Binding(get: { approvals.flag("review") }, set: { review("setReview", ["on": $0]) }))
      ForEach(approvals.rows("rules"), id: \.uid) { saved in
        HStack {
          Text((saved.flag("ask") ? "Ask · " : "Allow · ") + saved.str("text"))
          Spacer()
          Button("Remove") { review("deleteRule", ["id": saved.uid]) }
        }
      }
      Picker("Action", selection: $ask) {
        Text("Ask first").tag(true)
        Text("Allow").tag(false)
      }
      TextField("Describe a rule", text: $rule)
      Button("Save Rule") {
        review("saveRule", ["ask": ask, "text": rule])
        rule = ""
      }.disabled(rule.isEmpty, reason: "Enter a rule to add it.")
    }.disabled(
      reviewing || approvals.isEmpty,
      reason: reviewing ? "Loading approval settings…" : "Connect to a server to load the rules."
    ).onAppear { review() }
    if !approvals.rows("screenChoices").isEmpty {
      permissions("Computer use", "screenChoices", "setScreen")
        .disabled(!approvals.str("screenHold").isEmpty, reason: approvals.str("screenHold"))
    }
    permissions("Commands", "choices", "setComputer")
  }

  func permissions(_ title: String, _ key: String, _ method: String) -> some View {
    Section(title) {
      ForEach(approvals.rows(key), id: \.uid) { host in
        let may = host.str("may")
        Picker(
          host.str("name"),
          selection: Binding(
            get: { may },
            set: { value in
              review(method, ["id": host.uid, "name": host.str("name"), "may": value])
            })
        ) {
          Text("Ask each time").tag("ask")
          Text("Allow").tag("always")
          Text("Never").tag("never")
        }
      }
    }.disabled(reviewing, reason: "Updating permissions…")
  }
}

struct ModelPosition: Identifiable {
  let kind: String
  let index: Int
  var id: String { "\(kind)-\(index)" }
}
struct ModelAccounts: View {
  @ObservedObject var store = app.store
  @ViewBuilder private func accountSection(
    _ title: String, key: String, signIn: String, signOut: String
  ) -> some View {
    let account = store.state.row(key)
    let pending = account.row("pending")
    let starting = store.signingIn[key] != nil
    let leaving = store.signingOut[key] != nil
    Section(title) {
      if account.flag("signedIn") {
        LabeledContent(account.str("email").isEmpty ? "Signed in" : account.str("email")) {
          Button("Sign Out", role: .destructive) {
            store.signOutAccount(key, method: signOut)
          }.disabled(leaving, reason: "Signing out…")
        }
      } else if let url = URL(string: pending.str("url")), url.scheme == "https" {
        Link("Enter code in browser", destination: url)
        HStack {
          Text(pending.str("code")).font(.title2.monospaced()).textSelection(.enabled)
          Spacer()
          Button("Cancel") {
            store.signOutAccount(key, method: signOut)
          }.disabled(leaving, reason: "Cancelling…")
        }
      } else if starting {
        HStack {
          ProgressView().controlSize(.small)
          Text("Getting a code…").foregroundStyle(.secondary)
          Spacer()
          Button("Cancel") {
            store.signOutAccount(key, method: signOut)
          }.disabled(leaving, reason: "Cancelling…")
        }
      } else {
        Button("Sign In with \(title)…") {
          store.signInAccount(key, method: signIn)
        }.disabled(leaving, reason: "Signing out…")
      }
    }
  }
  var body: some View {
    accountSection("ChatGPT", key: "chatgpt", signIn: "signIn", signOut: "signOut")
    accountSection("Grok", key: "grok", signIn: "signInGrok", signOut: "signOutGrok")
  }
}

struct Models: View {
  @ObservedObject var store = app.store
  @State private var kind = "bots"
  @State private var address = ""
  @State private var model = ""
  @State private var key = ""
  @State private var window = ""
  @State private var attempt = ""
  @State private var offered = [Row]()
  var body: some View {
    Section("Model order") {
      ForEach(["bots", "voice", "images", "videos"], id: \.self) { list in
        let entries = store.state.row("ownModels")[list] as? [Any] ?? []
        ForEach(entries.indices.map { ModelPosition(kind: list, index: $0) }) { position in
          let i = position.index
          let entry = entries[i] as? Row
          let builtIn = entries[i] as? String
          LabeledContent(list.capitalized) {
            Text(entry?.str("model") ?? (builtIn == "grok" ? "Grok" : "ChatGPT"))
            if i > 0 {
              Button("Move Up") {
                var order = entries.map { ($0 as? Row)?.uid ?? ($0 as? String) ?? "chatgpt" }
                order.swapAt(i, i - 1)
                store.perform { try await store.rpc("orderModels", [list, order]) }
              }
            }
            if let entry {
              Button("Remove", role: .destructive) {
                store.perform { try await store.rpc("disconnectModel", [entry.uid]) }
              }
            }
          }
        }
      }
    }
    Section("Connect a model") {
      Picker("Use for", selection: $kind) {
        ForEach(["bots", "transcription", "speech", "images", "videos"], id: \.self) {
          Text($0.capitalized)
        }
      }
      TextField("Server address", text: $address)
      SecureField("API key (optional)", text: $key)
      HStack {
        TextField("Model", text: $model)
        Button("Find Models") {
          store.perform {
            offered = try await store.rpc("servedModels", [address, key]) as? [Row] ?? []
          }
        }.disabled(address.isEmpty, reason: "Enter the model server’s address.")
      }
      if !offered.isEmpty {
        Picker("Available", selection: $model) {
          ForEach(offered, id: \.uid) { Text($0.uid).tag($0.uid) }
        }
      }
      if kind == "bots" { TextField("Context window (optional)", text: $window) }
      if attempt.isEmpty {
        Button("Connect") {
          let token = UUID().uuidString
          let input = ["address": address, "model": model, "key": key, "window": window]
          attempt = token
          store.perform {
            defer { attempt = "" }
            try await store.rpc("connectModel", [kind, input, token])
            key = ""
            address = ""
            model = ""
            offered = []
          }
        }.disabled(address.isEmpty, reason: "Enter the model server’s address.")
      } else {
        Button("Cancel Connection") {
          store.perform { try await store.rpc("cancelConnectModel", [attempt]) }
        }
      }
    }
  }
}
