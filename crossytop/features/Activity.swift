struct BotActivity: View {
  let bot: Row
  @ObservedObject var store = app.store
  private var items: InspectorItems { store.inspectorItems[bot.uid] ?? InspectorItems() }
  private var skills: [Row] { items.skills }

  private var host: Row? { store.hosts.first { $0.uid == bot.str("server") } }

  var body: some View {
    VStack(spacing: 20) {
      Routines(bot: bot.uid)
      if let host {
        InspectorSection("Computer") {
          Button {
            if host.str("screen") == "ready" && !host.flag("self") {
              store.dialog = Dialog("screen", host)
            } else {
              store.dialog = Dialog("computers")
            }
          } label: {
            HStack {
              VStack(alignment: .leading, spacing: 3) {
                Text(host.flag("self") ? "This Mac" : host.str("name"))
                Text(host.flag("online") ? "Online" : "Offline").foregroundStyle(.secondary).font(
                  .callout)
              }
              Spacer()
              Image(systemName: host.flag("self") ? "laptopcomputer" : "desktopcomputer")
                .font(.title2).foregroundStyle(.secondary)
            }.contentShape(Rectangle())
          }.buttonStyle(.plain)
          if host.str("screen") == "blocked" {
            if host.flag("self") {
              Button("Allow Screen Access…") {
                store.perform { try await store.rpc("allowScreen") }
              }
            } else {
              Text("Allow screen access on \(host.str("name")) to view it here.")
                .font(.callout).foregroundStyle(.secondary)
            }
          }
        }
        VoiceSettings(bot: bot, host: host)
      }
      InspectorSection("Tools") {
        Button {
          app.model.v_board = bot.uid
          app.model.v_inspector = false
        } label: {
          Label("Whiteboard", systemImage: "scribble.variable")
        }.buttonStyle(.plain)
        if !skills.isEmpty {
          DisclosureGroup("Skills") {
            ForEach(skills, id: \.uid) { skill in
              Toggle(
                skill.str("name"),
                isOn: Binding(
                  get: { items.choices[skill.uid] as? Bool ?? skill.flag("on") },
                  set: { on in
                    store.perform {
                      try await store.feature(
                        "skills", "turn", ["id": skill.uid, "on": on], bot: bot.uid)
                      store.inspectorItems[bot.uid]?.choices[skill.uid] = on
                    }
                  }
                )
              ).help(skill.str("description"))
            }
          }
        }
        let commands = store.detail.strings("commands")
        if !commands.isEmpty {
          DisclosureGroup("Recent Commands") {
            Text(commands.reversed().joined(separator: "\n")).font(
              .system(.caption, design: .monospaced)
            )
            .textSelection(.enabled)
          }
        }
        if !bot.str("instructions").isEmpty {
          DisclosureGroup("Instructions") {
            Text(bot.str("instructions")).textSelection(.enabled).foregroundStyle(.secondary)
          }
        }
      }
    }
    .task(id: store.libraryRevision) {
      let revision = store.libraryRevision
      guard items.skillsRevision != revision, host?.strings("can").contains("skills") == true else {
        return
      }
      do {
        let entries = try await store.feature("skills", "library")
        let selections = try await store.feature("skills", "choices", bot: bot.uid)
        if !Task.isCancelled {
          var updated = items
          updated.skills = entries as? [Row] ?? []
          updated.choices = selections as? Row ?? [:]
          updated.skillsRevision = revision
          store.inspectorItems[bot.uid] = updated
        }
      } catch { if !Task.isCancelled { store.show(error) } }
    }
  }
}

private struct VoiceSettings: View {
  let bot: Row
  let host: Row
  @ObservedObject var store = app.store
  @State private var expanded = false
  @State private var saving = false
  var voice: Row { bot.row("voice") }

  var body: some View {
    let spoken = host.row("voice")
    let options = store.voiceOptions
    if !voice.isEmpty && !options.isEmpty {
      InspectorSection("Voice chat") {
        HStack(spacing: 7) {
          Button {
            expanded.toggle()
          } label: {
            Label("Voice", systemImage: expanded ? "chevron.down" : "chevron.right")
              .font(.body).contentShape(Rectangle())
          }.buttonStyle(.plain).help("Speed and Language").accessibilityLabel("Speed and Language")
          Spacer()
          if spoken.str("kind") == "own" {
            choice("Voice", "ownVoice", spoken.strings("voices"), defaultLabel: "Default")
              .labelsHidden()
          } else {
            choice("Voice", "voice", options.strings("voices"))
              .labelsHidden()
          }
        }
        if expanded {
          let speeds = options.row("speeds")
          choice("Speed", "speed", speeds.keys.sorted(), labels: speeds)
          choice("Language", "language", options.strings("languages"), defaultLabel: "Auto-detect")
        }
      }.disabled(saving, reason: "Saving voice settings…")
    }
  }

  func choice(
    _ label: String, _ key: String, _ options: [String], labels: Row = [:],
    defaultLabel: String? = nil
  ) -> some View {
    Picker(
      label,
      selection: Binding(
        get: {
          let value = voice.str(key)
          return options.contains(value) ? value : (defaultLabel == nil ? options.first ?? "" : "")
        },
        set: { value in
          var updated = voice
          updated[key] = value.isEmpty ? NSNull() : value as Any
          saving = true
          store.perform {
            defer { saving = false }
            try await store.command("bot.update", ["botId": bot.uid, "voice": updated])
          }
        })
    ) {
      if let defaultLabel { Text(defaultLabel).tag("") }
      ForEach(options, id: \.self) { value in
        Text(labels[value] as? String ?? (key == "voice" ? value.capitalized : value)).tag(value)
      }
    }.pickerStyle(.menu).controlSize(.small)
  }
}
