struct Routines: View {
  let bot: String
  @ObservedObject var store = app.store

  var body: some View {
    let routines = store.detail.rows("routines")
    InspectorSection("Routines", action: routines.isEmpty ? nil : start) {
      if routines.isEmpty {
        Button(action: start) { Label("New Routine…", systemImage: "clock.badge.plus") }
          .buttonStyle(.plain)
      } else {
        ForEach(routines, id: \.uid) { routine in
          RoutineRow(bot: bot, routine: routine)
        }
      }
    }
  }

  func start() {
    var draft = store.drafts[bot] ?? Draft()
    guard draft.edit == nil, !store.sending.contains(bot) else {
      store.notice = "Finish editing or sending your message before creating a routine."
      return
    }
    draft.text += (draft.text.isEmpty ? "" : "\n") + "Create a routine that "
    store.drafts[bot] = draft
    store.composerFocus += 1
  }
}

private struct RoutineRow: View {
  let bot: String
  let routine: Row
  @ObservedObject var store = app.store
  @State private var expanded = false
  @State private var saving = false
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 10) {
        Button {
          expanded.toggle()
        } label: {
          HStack(spacing: 9) {
            Image(systemName: expanded ? "chevron.down" : "clock").frame(width: 18).foregroundStyle(
              .secondary)
            VStack(alignment: .leading, spacing: 3) {
              Text(routine.str("title"))
              Text(routine.str("summary")).foregroundStyle(.secondary).font(.callout)
            }.multilineTextAlignment(.leading)
            Spacer(minLength: 0)
          }.contentShape(Rectangle())
        }.buttonStyle(.plain).help("Routine Details")
        Toggle(
          routine.str("title"),
          isOn: Binding(
            get: { routine.flag("enabled") },
            set: { value in
              saving = true
              store.perform {
                defer { saving = false }
                try await store.command(
                  "routine.enable", ["botId": bot, "routineId": routine.uid, "enabled": value])
              }
            })
        ).labelsHidden().toggleStyle(.switch).controlSize(.small).disabled(
          saving, reason: "Saving this routine…")
      }
      if expanded {
        Text(routine.str("instructions")).foregroundStyle(.secondary).textSelection(.enabled)
        if routine.num("nextRunAt") > 0 {
          let next = Date(timeIntervalSince1970: Double(routine.num("nextRunAt")) / 1000)
          Text("Next run \(next.formatted())").font(.caption)
        }
        if let hook = store.detail.row("webhooks")[routine.uid] as? Row {
          HookEditor(bot: bot, routine: routine.uid, hook: hook)
        }
        let runs = store.detail.row("runs").rows(routine.uid)
        if !runs.isEmpty {
          DisclosureGroup("Run History") {
            ForEach(runs, id: \.uid) { run in
              Text(run.date.formatted() + " · " + run.str("by")).font(.caption)
              if !run.str("error").isEmpty {
                Text(run.str("error")).foregroundStyle(.red).textSelection(.enabled)
              }
            }
          }
        }
        HStack {
          Button("Run Now") {
            store.perform {
              try await store.feature("triggers", "test", ["routineId": routine.uid], bot: bot)
            }
          }
          Button("Delete…", role: .destructive) {
            store.dialog = Dialog("routine", ["botId": bot, "routineId": routine.uid])
          }
        }.controlSize(.small)
      }
    }
  }
}

struct HookEditor: View {
  let bot: String
  let routine: String
  let hook: Row
  @State private var sender = ""
  @State private var secret = ""
  var body: some View {
    DisclosureGroup("Webhook") {
      Text(hook.str("url")).textSelection(.enabled)
      Picker("Sender", selection: $sender) {
        ForEach(["bearer", "github", "stripe", "slack", "standard"], id: \.self) {
          Text($0.capitalized)
        }
      }
      SecureField("New secret", text: $secret)
      HStack {
        if !hook.str("secret").isEmpty {
          Button("Copy Secret") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(hook.str("secret"), forType: .string)
          }
        }
        Button("Save") {
          var fields: Row = ["botId": bot, "routineId": routine, "sender": sender]
          if !secret.isEmpty { fields["secret"] = secret }
          app.store.perform {
            try await app.store.command("routine.webhook", fields)
            secret = ""
          }
        }
      }
    }.onAppear { sender = hook.str("sender") }
  }
}
