struct Outgoing: View {
  let item: Row
  @ObservedObject var store = app.store
  @State private var fields = [String: String]()
  @State private var busy = false
  var body: some View {
    let card = item.row("card")
    let data = card.row("data")
    let fixed = data.strings("fixed")
    VStack(alignment: .leading) {
      Text("Review · " + data.str("app")).font(.title2.bold())
      ForEach(["to", "cc", "bcc", "subject", "body"], id: \.self) { key in
        if key == "to" || key == "body" || data.str("kind") == "email" {
          LabeledContent(key.capitalized) {
            TextField(
              key.capitalized, text: Binding(get: { fields[key] ?? "" }, set: { fields[key] = $0 }),
              axis: .vertical
            )
            .lineLimit(key == "body" ? 4...12 : 1...3).crossyField().disabled(
              fixed.contains(key), reason: "This app doesn’t allow changing this field.")
          }
        }
      }
      ForEach(data.rows("files"), id: \.selfPath) { file in
        Text(file.str("name") + " " + file.str("changed"))
      }
      HStack {
        Button("Cancel") { store.dialog = nil }.keyboardShortcut(.cancelAction)
        Spacer()
        Button("Discard") { decide("discard") }
        Button("Send") { decide("send") }.buttonStyle(.borderedProminent)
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
    let card = item.row("card")
    let data = card.row("data")
    var edit: Row = fields
    for key in ["to", "cc", "bcc"] {
      let old = data.strings(key)
      let text = fields[key] ?? ""
      edit[key] =
        old.joined(separator: ", ") == text
        ? old : text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
    }
    edit["files"] = data.rows("files").map(\.selfPath)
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
