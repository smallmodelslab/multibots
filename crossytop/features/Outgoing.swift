struct MessageDraft: View {
  let fields: Row
  let draft: Row
  @State private var deciding = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("iMessage to " + draft.str("to")).font(.headline)
      if let address = draft["address"] as? String, address != draft.str("to") {
        Text(address).foregroundStyle(.secondary)
      }
      Text(draft.str("text")).textSelection(.enabled)
      if let outcome = draft["outcome"] as? String { Text(outcome).foregroundStyle(.secondary) }
      if let holds = draft["holds"] as? Row {
        if let error = draft["error"] as? String {
          Text("Not sent. " + error).foregroundStyle(.red).textSelection(.enabled)
        }
        HStack {
          ForEach([false, true], id: \.self) { send in
            let hold = holds.str(send ? "send" : "decline")
            let action = draft.str("state") == "failed" ? "Try Again" : "Send Message"
            Button(send ? action : "Don’t Send") {
              guard !deciding else { return }
              deciding = true
              app.store.perform {
                defer { deciding = false }
                try await app.store.command(
                  "draft.decide", fields.merging(["send": send]) { _, new in new })
              }
            }.disabled(deciding || !hold.isEmpty, reason: deciding ? "Saving your decision…" : hold)
          }
        }
        if !holds.str("send").isEmpty { Text(holds.str("send")).foregroundStyle(.secondary) }
      }
    }.padding(12).background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 13))
  }
}

struct Outgoing: View {
  let item: Row
  @ObservedObject var store = app.store
  @State private var fields = [String: String]()
  @State private var removed = Set<String>()
  @State private var busy = false

  private var card: Row { item.row("card") }
  private var data: Row { card.row("data") }
  private var fixed: [String] { data.strings("fixed") }
  private var files: [Row] { data.rows("files").filter { !removed.contains($0.selfPath) } }
  private var parameters: [[String]] { data["more"] as? [[String]] ?? [] }

  private func recipients(_ key: String) -> [String] {
    let original = data.strings(key)
    let text = fields[key] ?? ""
    if original.joined(separator: ", ") == text { return original }
    return text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
  }
  private var unavailable: String? {
    if !fixed.contains("to") && recipients("to").isEmpty { return "Enter a recipient." }
    if let gone = files.first(where: { $0.str("changed") == "gone" }) {
      return fixed.contains("files")
        ? "Ask for a new draft without the missing attachment."
        : "Remove \(gone.str("name")) before sending."
    }
    return nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text("Review · " + data.str("app")).font(.title2.bold())
      ScrollView {
        VStack(alignment: .leading, spacing: 10) {
          if !data.str("error").isEmpty {
            Text(data.str("error")).foregroundStyle(.red).textSelection(.enabled)
          }
          ForEach(parameters.indices, id: \.self) { i in
            let pair = parameters[i]
            if pair.count == 2 { LabeledContent(pair[0], value: pair[1]).textSelection(.enabled) }
          }
          ForEach(["to", "cc", "bcc", "subject", "body"], id: \.self) { key in
            if key == "to" || key == "body" || data.str("kind") == "email" {
              LabeledContent(key.capitalized) {
                TextField(
                  key.capitalized,
                  text: Binding(get: { fields[key] ?? "" }, set: { fields[key] = $0 }),
                  axis: .vertical
                )
                .lineLimit(key == "body" ? 4...12 : 1...3).crossyField()
                .disabled(
                  fixed.contains(key), reason: "This app doesn’t allow changing this field.")
              }
            }
          }
          ForEach(files, id: \.selfPath) { file in
            HStack {
              let missing = file.str("changed") == "gone"
              Button(file.str("name")) { store.saveFile(item.uid, file.selfPath) }
                .disabled(missing, reason: "This file is missing.")
              if missing {
                Text("Missing").foregroundStyle(.red)
              } else if file.str("changed") == "changed" {
                Text("Changed").foregroundStyle(.orange)
              }
              Spacer()
              Button("Remove") { removed.insert(file.selfPath) }
                .disabled(
                  fixed.contains("files"), reason: "This app requires the original attachments.")
            }
          }
        }.padding(2)
      }.frame(maxHeight: 360)
      if let unavailable { Text(unavailable).foregroundStyle(.secondary) }
      HStack {
        Button("Cancel") { store.dialog = nil }.keyboardShortcut(.cancelAction)
        Spacer()
        Button("Discard") { decide("discard") }
        Button("Send") { decide("send") }.buttonStyle(.borderedProminent)
          .disabled(unavailable != nil, reason: unavailable ?? "")
      }
    }.padding(22).frame(width: 490).disabled(busy, reason: "Updating this draft…").onAppear {
      for field in ["to", "cc", "bcc"] {
        fields[field] = data.strings(field).joined(separator: ", ")
      }
      fields["body"] = data.str("body")
      fields["subject"] = data.str("subject")
    }
  }
  func decide(_ choice: String) {
    guard !busy else { return }
    var edit: Row = fields
    for key in ["to", "cc", "bcc"] { edit[key] = recipients(key) }
    edit["files"] = files.map(\.selfPath)
    edit["added"] = [Row]()
    busy = true
    store.perform {
      defer { busy = false }
      try await store.command(
        "card.decide",
        [
          "botId": item.uid, "messageId": item.str("messageId"), "cardId": card.uid,
          "choice": choice, "input": edit,
        ])
      store.dialog = nil
    }
  }
}

struct CopyDraft: View {
  let data: Row
  @FocusState private var focused: Bool
  @State private var edit: String?
  @State private var editing = false
  @State private var copied: String?

  var body: some View {
    let text = edit ?? data.str("body")
    VStack(alignment: .leading, spacing: 10) {
      Label(data.str("title"), systemImage: "doc").bold()
      if !data.str("destination").isEmpty {
        Text("For: " + data.str("destination")).foregroundStyle(.secondary)
      }
      if editing {
        TextField("Message", text: Binding(get: { text }, set: { edit = $0 }), axis: .vertical)
          .lineLimit(1...14)
          .focused($focused)
          .onAppear { focused = true }
      } else {
        Text(text).textSelection(.enabled)
      }
      HStack {
        Spacer()
        Button(editing ? "Done" : "Edit") { editing.toggle() }
        Button(copied == text ? "Copied" : "Copy") {
          NSPasteboard.general.clearContents()
          if NSPasteboard.general.setString(text, forType: .string) { copied = text }
        }.buttonStyle(.borderedProminent)
      }
    }.padding(14).frame(maxWidth: 460)
      .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 14))
  }
}
