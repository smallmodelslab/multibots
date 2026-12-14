// A persistent decision changes how all future requests are reviewed.
// Show its exact scope before saving it, independently of this one request.
struct Approval: View {
  let bot: String
  let message: String
  let card: Row
  @ObservedObject private var store = app.store
  @State private var saving = false
  @State private var pending: Decision?

  private struct Decision: Identifiable {
    let id: String
    let scope: String
  }

  private var data: Row { card.row("data") }
  private var computer: String { data.row("computer").str("name") }
  private var allow: String { data.str("allow") }
  private var warning: String? {
    switch data.str("warning") {
    case "undo": return "This can’t be undone."
    case "security": return "This changes sign-in or security settings."
    case "shares": return "This shares your data outside this chat."
    default: return nil
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      if card.str("state") == "waiting" {
        Text(data.str("action")).font(.headline).textSelection(.enabled)
        ForEach(data.rows("inputs").indices, id: \.self) { index in
          let input = data.rows("inputs")[index]
          let label = input.str("label")
          Text(label).font(.caption).foregroundStyle(.secondary)
          Text(input.str("value"))
            .font(["Code", "Command"].contains(label) ? .body.monospaced() : .body)
            .textSelection(.enabled)
        }
        if !data.str("why").isEmpty { Text(data.str("why")) }
        if !computer.isEmpty { Text("Every command on \(computer) needs your approval.") }
        if let rule = data["rule"] as? Row {
          Text("Your rule asks first for “\(rule.str("text"))”.")
          Button("Edit Rules…") { store.dialog = Dialog("rules") }.buttonStyle(.link)
        }
        if let warning {
          Label(warning, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
        }
        if data.num("until") > 0 {
          let deadline = Date(timeIntervalSince1970: Double(data.num("until")) / 1000)
          Text("Expires at \(deadline.formatted(date: .omitted, time: .standard))")
            .font(.caption).foregroundStyle(.secondary)
        }
        ViewThatFits(in: .horizontal) {
          HStack { choices }
          VStack(alignment: .leading) { choices }
        }
      } else if card.str("choice") == "expired" && !allow.isEmpty && !data.flag("saved")
        && data["rule"] as? Row == nil
      {
        Button("Always Allow Next Time…") {
          pending = Decision(id: "next", scope: allow)
        }
      }
    }
    .disabled(saving, reason: "Saving your decision…")
    .confirmationDialog(
      "Change future approvals?",
      isPresented: Binding(
        get: { pending != nil }, set: { if !$0 { pending = nil } }
      ), presenting: pending
    ) { decision in
      Button(decision.id == "never" ? "Block Commands" : "Always Allow") { submit(decision.id) }
      Button("Cancel", role: .cancel) {}
    } message: { decision in
      Text(decision.scope)
    }
  }

  @ViewBuilder private var choices: some View {
    Button("Deny") { submit("deny") }
    Button("Allow Once") { submit("once") }.buttonStyle(.borderedProminent)
    if !computer.isEmpty {
      Menu("More") {
        Button("Always Allow…") {
          pending = Decision(
            id: "always",
            scope: "All bots will be able to run commands on \(computer) without asking.")
        }
        Button("Never Allow…") {
          pending = Decision(
            id: "never", scope: "Block all bots from running commands on \(computer).")
        }
      }.fixedSize()
    } else if !allow.isEmpty && data["rule"] as? Row == nil {
      Button("Always Allow…") { pending = Decision(id: "always", scope: allow) }
    }
  }

  private func submit(_ choice: String) {
    guard !saving else { return }
    saving = true
    store.perform {
      defer { saving = false }
      if choice == "next" {
        try await store.feature("approvals", "allowNext", ["cardId": card.uid], bot: bot)
      } else {
        try await store.command(
          "card.decide", ["botId": bot, "messageId": message, "cardId": card.uid, "choice": choice])
      }
    }
  }
}
