struct ChatView: View {
  @ObservedObject var store = app.store
  var body: some View {
    VStack(spacing: 0) {
      if !store.notice.isEmpty {
        HStack {
          Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
          Text(store.notice).textSelection(.enabled)
          Spacer()
          Button("Dismiss") { store.notice = "" }
        }.padding(10).background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
          .padding(8)
      }
      switch store.status {
      case .connecting(let detail):
        ProgressView(detail).frame(maxHeight: .infinity)
      case .failed(let reason):
        VStack(spacing: 12) {
          Text("Couldn’t connect to Multibots").font(.headline)
          Text(reason).textSelection(.enabled).foregroundStyle(.secondary)
          Button("Try Again") { store.connect() }
        }.padding().frame(maxHeight: .infinity)
      case .ready:
        let waiting = store.state.row("waiting")
        if !waiting.isEmpty {
          Text(
            waiting.flag("appOpen")
              ? "Quit the older Multibots app so the runtime can start."
              : "Open the latest Multibots desktop app once to transfer your saved sign-ins."
          ).padding()
        } else if store.selected.isEmpty {
          welcome
        } else {
          Conversation(id: store.selected).id(store.selected)
        }
      }
    }.frame(maxWidth: .infinity, maxHeight: .infinity)
  }
  var welcome: some View {
    VStack(spacing: 14) {
      HStack(spacing: -8) {
        Avatar(bot: ["hue": 345, "accessories": ["hat": "beanie", "glasses": "none"]], size: 82)
          .rotationEffect(
            .degrees(-12))
        Avatar(bot: ["hue": 210, "accessories": ["hat": "party", "glasses": "round"]], size: 108)
          .offset(y: -12)
        Avatar(bot: ["hue": 45, "accessories": ["hat": "cap", "glasses": "sunglasses"]], size: 82)
          .rotationEffect(
            .degrees(10))
      }
      Text("Meet your bots").font(.system(size: 28, weight: .bold, design: .rounded))
      Text("Give each bot a job, then chat with it here.").foregroundStyle(.secondary)
      Button {
        store.action("new")
      } label: {
        Label("Create a Bot", systemImage: "plus").padding(.horizontal, 10)
      }
      .controlSize(.large).buttonStyle(.borderedProminent)
      Button("Sign in with ChatGPT or Grok…") { store.action("settings") }.buttonStyle(.link)
    }.padding(20).frame(maxHeight: .infinity)
  }
}

extension View {
  func conversationPane() -> some View {
    frame(maxWidth: .infinity, maxHeight: .infinity)
      .onGeometryChange(for: Bool.self) {
        $0.size.width < 520
      } action: {
        app.store.compactTitle = $0
      }
      // Only the space before Details matters. Hiding the sidebar must
      // not move the buttons across the window and back during the slide.
      .onGeometryChange(for: Bool.self) {
        $0.frame(in: .global).maxX < 620
      } action: {
        app.model.v_compactNavigation = $0
      }
  }
}

struct ConversationTitleView: View {
  @ObservedObject var store = app.store
  var body: some View {
    if store.selected.isEmpty {
      Text("Multibots").font(.headline)
    } else {
      let name = store.name(store.current)
      Button {
        store.action("details")
      } label: {
        HStack(spacing: 5) {
          Portrait(bot: store.current, size: 26).fixedSize()
          Text(name).fontWeight(.semibold).lineLimit(1).truncationMode(.tail)
            .frame(maxWidth: store.compactTitle ? 60 : 180)
            .fixedSize(horizontal: true, vertical: false)
          Image(systemName: "chevron.right").font(.caption2.bold()).foregroundStyle(.secondary)
            .fixedSize()
        }
        .padding(.trailing, 3)
        .frame(minHeight: 34)
        .contentShape(Capsule())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Conversation details for " + name)
      .help(name + " — Conversation Details")
    }
  }
}

// Messages in a short exchange share a time. In a group, keep the name
// with the first bubble and the portrait with the last one in each turn.
struct Turn: Identifiable {
  let message: Row
  let timestamp: Bool
  let first: Bool
  let last: Bool
  var id: String { message.uid }
  static func transcript(_ messages: [Row]) -> [Turn] {
    func gap(_ earlier: Row, _ later: Row) -> Bool {
      later.num("at") - earlier.num("at") > 5 * 60_000
        || !Calendar.current.isDate(earlier.date, inSameDayAs: later.date)
    }
    func sameSender(_ a: Row, _ b: Row) -> Bool {
      a.str("role") == b.str("role") && a.row("from").str("botId") == b.row("from").str("botId")
        && a.row("to").str("botId") == b.row("to").str("botId")
    }
    return messages.indices.map { i in
      let item = messages[i]
      let time = i == 0 || gap(messages[i - 1], item)
      let first = time || !sameSender(messages[i - 1], item)
      let last =
        i + 1 == messages.count || !sameSender(item, messages[i + 1]) || gap(item, messages[i + 1])
      return Turn(message: item, timestamp: time, first: first, last: last)
    }
  }
}
extension Dictionary where Key == String, Value == Any {
  var date: Date { Date(timeIntervalSince1970: Double(num("at")) / 1000) }
}
extension String {
  var messageText: AttributedString {
    (try? AttributedString(
      markdown: self, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
      ?? AttributedString(self)
  }
}

// Listen only to live scrolling in this transcript. Programmatic jumps and
// AppKit laying out another pane must not change the reader's preference.
private struct ReadingPosition: NSViewRepresentable {
  @Binding var following: Bool

  final class Observer: NSView {
    var events: AnyCancellable?
  }

  func makeNSView(context: Context) -> Observer {
    let view = Observer()
    let center = NotificationCenter.default
    view.events = center.publisher(for: NSScrollView.willStartLiveScrollNotification)
      .merge(with: center.publisher(for: NSScrollView.didEndLiveScrollNotification))
      .sink { [weak view] event in
        guard let scroll = view?.enclosingScrollView, event.object as? NSScrollView === scroll,
          let document = scroll.documentView
        else { return }
        following =
          event.name == NSScrollView.didEndLiveScrollNotification
          && document.bounds.maxY - scroll.documentVisibleRect.maxY <= 20
      }
    return view
  }

  func updateNSView(_ view: Observer, context: Context) {}
}

extension View {
  @ViewBuilder fileprivate func anchorTranscript(_ following: Bool) -> some View {
    if #available(macOS 15, *) {
      self.defaultScrollAnchor(following ? .bottom : nil, for: .sizeChanges)
    } else {
      self
    }
  }
}

enum ChatTarget: Hashable {
  case latest
  case message(String)
}

struct Conversation: View {
  let id: String
  @ObservedObject var store = app.store
  @State var composing = false
  @StateObject var mic = Microphone()
  @State var pendingDictation = false
  @State private var following = true
  var draft: Draft { store.drafts[id] ?? Draft() }
  // A team uses its hosted model. A local bot can move to another server
  // unless it is pinned or already in a call.
  private var needsModel: Row? {
    let bot = store.current
    guard !bot.group, store.team(id) == nil,
      let host = store.hosts.first(where: { $0.uid == bot.str("server") }),
      host.str("model").isEmpty
    else { return nil }
    if !bot.str("call").isEmpty || bot.row("runsOn").uid == host.uid { return host }
    if store.state.str("cloud") == "offline"
      || store.hosts.contains(where: { $0.flag("server") && !$0.str("model").isEmpty })
    {
      return nil
    }
    return host
  }
  private var unavailable: String? { store.teamHold(id) }
  var busy: Bool { store.sending.contains(id) }
  var body: some View {
    let writers = store.writers(in: store.current)
    let setup = needsModel
    VStack(spacing: 0) {
      if let setup, !setup.flag("self") {
        Text("Connect a model on \(setup.str("name")) so \(store.name(store.current)) can reply.")
          .foregroundStyle(.secondary).padding(6)
      } else if !store.messages.isEmpty && setup != nil {
        Button("Connect a model to get replies…") { store.action("settings") }.buttonStyle(.link)
          .padding(6)
      }
      if store.detail.isEmpty {
        Group {
          if store.refreshing {
            ProgressView("Loading messages…")
          } else {
            Button("Retry Loading Messages") { store.refresh() }
          }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if store.messages.isEmpty && writers.isEmpty {
        VStack(spacing: 12) {
          Avatar(bot: store.current, size: 104)
          Text(store.name(store.current)).font(.system(size: 27, weight: .bold, design: .rounded))
          if setup?.flag("self") == true {
            Text("Choose how this Mac runs your bots.").foregroundStyle(.secondary)
            let choices = Group {
              Button("Sign In with ChatGPT") {
                store.action("settings")
                store.signInAccount("chatgpt", method: "signIn")
              }.buttonStyle(.borderedProminent)
              Button("Sign In with Grok") {
                store.action("settings")
                store.signInAccount("grok", method: "signInGrok")
              }
              Button("Use My Own Model…") { store.dialog = Dialog("models") }
            }
            ViewThatFits(in: .horizontal) {
              HStack { choices }.fixedSize()
              VStack { choices }
            }.controlSize(.large).padding(.top, 4)
          } else {
            Text(
              store.current.str("instructions").isEmpty
                ? "What would you like to work on?" : store.current.str("instructions")
            )
            .multilineTextAlignment(.center).foregroundStyle(.secondary).lineLimit(5).frame(
              maxWidth: 390)
          }
        }.padding().frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        GeometryReader { viewport in
          ScrollViewReader { proxy in
            ScrollView {
              LazyVStack(spacing: 4) {
                ForEach(Turn.transcript(store.messages)) { turn in
                  if turn.timestamp {
                    Text(turn.message.date.formatted(date: .abbreviated, time: .shortened))
                      .font(.caption.weight(.medium)).foregroundStyle(.secondary)
                      .padding(.vertical, 7)
                  }
                  if store.current.group, let note = turn.message.groupNote {
                    Text(note).foregroundStyle(.secondary).multilineTextAlignment(.center)
                      .padding(.vertical, 6).textSelection(.enabled).id(ChatTarget.message(turn.id))
                  } else {
                    Bubble(id: id, turn: turn, maximumWidth: min(680, viewport.size.width * 0.72))
                      .id(
                        ChatTarget.message(turn.id))
                  }
                }
                if store.current.group {
                  ForEach(store.members(store.current), id: \.uid) { bot in
                    if bot.rows("asking").contains(where: { $0.str("on") == "groups:" + id }) {
                      Button("Review request from " + store.name(bot)) { store.select(bot.uid) }
                    }
                  }
                }
                if !writers.isEmpty {
                  HStack {
                    ProgressView().controlSize(.small)
                    VStack(alignment: .leading) {
                      ForEach(writers, id: \.uid) { bot in
                        let who = store.current.group ? store.name(bot) + " · " : ""
                        Text(who + bot.str("working")).foregroundStyle(.secondary)
                      }
                    }
                    Spacer()
                    Button("Stop") {
                      for bot in writers {
                        store.perform { try await store.command("bot.stop", ["botId": bot.uid]) }
                      }
                    }
                  }
                  if !store.detail.str("recap").isEmpty {
                    Text(store.detail.str("recap")).textSelection(.enabled)
                  }
                }
                Color.clear.frame(height: 8).id(ChatTarget.latest)
              }.padding(.horizontal, 20)
                .background(ReadingPosition(following: $following).allowsHitTesting(false))
                .onGeometryChange(for: CGFloat.self) {
                  $0.size.height
                } action: { _ in
                  if following && store.jump == nil {
                    proxy.scrollTo(ChatTarget.latest, anchor: .bottom)
                  }
                }
            }
            .anchorTranscript(following)
            .clipped()
            .onAppear { scroll(proxy) }
            .onChange(of: store.jump) { target in
              if target != nil { scroll(proxy) }
            }
            .onChange(of: store.messages.last?.uid) { _ in
              if store.jump != nil { return scroll(proxy) }
              if store.messages.last?.isOwnMessage == true { following = true }
              if following { proxy.scrollTo(ChatTarget.latest, anchor: .bottom) }
            }
            .task(id: viewport.size) {
              // Reflow changes the bottom row after AppKit resizes the split.
              await Task.yield()
              if following && !Task.isCancelled {
                proxy.scrollTo(ChatTarget.latest, anchor: .bottom)
              }
            }
          }
        }
      }
      if let unavailable { Text(unavailable).foregroundStyle(.secondary).padding(6) }
      composer.padding([.horizontal, .bottom], 6)
    }.onAppear {
      composing = true
      markVisible()
    }
    .onDisappear { mic.discard() }
    .onChange(of: store.composerFocus) { _ in composing = true }
    .onChange(of: visibleLatest) { _ in markVisible() }
    .onReceive(
      NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)
    ) { _ in markVisible() }
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) {
      _ in markVisible()
    }
    .dropDestination(for: URL.self) { urls, _ in
      guard store.canAttach, urls.contains(where: \.isFileURL) else { return false }
      store.attach(urls)
      return true
    }
  }
  private var visibleLatest: String? {
    let last = store.current.row("last").str(store.current.group ? "messageId" : "id")
    return !last.isEmpty && store.messages.last?.uid == last ? last : nil
  }
  private func markVisible() {
    guard NSApp.isActive, app.windows[0]?.isKeyWindow == true, app.model.v_board.isEmpty,
      store.selected == id, visibleLatest != nil
    else { return }
    store.markSeen(store.current)
  }
  func scroll(_ proxy: ScrollViewProxy) {
    guard !store.messages.isEmpty else { return }
    let target = store.jump ?? .latest
    if case .message(let id) = target, !store.messages.contains(where: { $0.uid == id }) { return }
    following = target == .latest
    proxy.scrollTo(target, anchor: following ? .bottom : .center)
    if store.jump != nil { store.jump = nil }
  }
  var composer: some View {
    VStack(alignment: .leading, spacing: 6) {
      if draft.reply != nil || draft.edit != nil {
        HStack {
          Text(draft.edit == nil ? "Replying to “\(draft.reply?.text ?? "")”" : "Editing message")
            .foregroundStyle(.secondary).lineLimit(1)
          Spacer()
          Button("Cancel") {
            if draft.edit != nil {
              store.drafts[id]?.edit = nil
            } else {
              store.drafts[id]?.reply = nil
            }
          }
        }
      }
      CrossyMessageComposer(
        placeholder: "Message \(store.name(store.current))",
        text: Binding(get: { draft.input }, set: { store.drafts[id, default: Draft()].input = $0 }),
        focus: $composing, editing: draft.edit != nil,
        showSendButtonOnInput: !dictating,
        attachments: draft.edit == nil ? draft.files : [],
        preview: StandardAttachmentPreview(cropImageToFill: true, alwaysShowRemoveButton: true),
        expandComposerToIncludePreviews: true,
        acceptDrops: true, onDropFiles: store.attach,
        removeFile: { file in store.drafts[id]?.files.removeAll { $0 == file } },
        leading: Button {
          store.action("attach")
        } label: {
          Image(systemName: "plus").font(.system(size: 15, weight: .semibold))
            .frame(width: 28, height: 28).background(Color.primary.opacity(0.085), in: Circle())
        }.buttonStyle(.plain).help(
          draft.edit == nil ? "Attach Files" : "Finish editing before attaching files."
        ).accessibilityLabel("Attach Files"),
        send: send
      ) {
        if dictating || (draft.edit == nil && !store.current.group && store.team(id) == nil) {
          dictate
          if !dictating,
            let host = store.hosts.first(where: { $0.uid == store.current.str("server") }),
            !host.row("voice").isEmpty
          {
            Button {
              var bot = store.current
              bot["voiceKind"] = host.row("voice").str("kind")
              store.dialog = Dialog("voice", bot)
            } label: {
              Image(systemName: "phone.fill").frame(width: 16, height: 21)
            }.help("Voice Chat")
          }
        }
      }
    }
    .disabled(busy || unavailable != nil, reason: unavailable ?? "Sending your message…")
    .padding(.horizontal, 6)
    .padding(.bottom, 6)
  }
  var ready: Bool {
    !busy && !dictating && unavailable == nil
      && (!draft.input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || (draft.edit == nil && !draft.files.isEmpty))
  }
  func send() {
    guard ready else { return }
    let item = draft
    let group = store.current.group
    store.sending.insert(id)
    store.perform {
      defer { store.sending.remove(id) }
      if let edit = item.edit {
        try await store.command(
          "message.edit", ["botId": id, "messageId": edit.id, "text": edit.text])
      } else if !item.files.isEmpty && store.largeFiles(id) {
        try await store.sendFiles(id, item)
      } else {
        let uploads = try await Task.detached {
          try item.files.map { file -> [String: String] in
            let data = try Data(contentsOf: file, options: .mappedIfSafe)
            guard data.count <= 25 * 1024 * 1024 else {
              throw CrossyChannel.Failure("Each file must be 25 MB or smaller.")
            }
            return [
              "name": file.lastPathComponent,
              "type": UTType(filenameExtension: file.pathExtension)?.preferredMIMEType
                ?? "application/octet-stream", "data": data.base64EncodedString(),
            ]
          }
        }.value
        var fields: Row = [group ? "groupId" : "botId": id, "text": item.text, "uploads": uploads]
        fields["replyTo"] = item.reply?.id
        if group {
          try await store.feature("groups", "send", fields)
        } else {
          try await store.command("bot.send", fields)
        }
      }
      if let edit = item.edit {
        if store.drafts[id]?.edit == edit { store.drafts[id]?.edit = nil }
      } else if store.drafts[id] == item {
        store.drafts[id] = nil
      }
      if store.selected == id {
        store.jump = nil
        composing = true
      }
    }
  }
}

struct ChatBubble: Shape {
  let mine: Bool
  let tail: Bool
  func path(in rect: CGRect) -> Path {
    let radius = min(17, rect.height / 2)
    guard tail else {
      return Path(roundedRect: rect, cornerSize: CGSize(width: radius, height: radius))
    }
    let left = rect.minX
    let top = rect.minY
    let x = rect.maxX
    let y = rect.maxY
    var path = Path()
    path.move(to: CGPoint(x: left + radius, y: top))
    path.addArc(
      tangent1End: CGPoint(x: x, y: top), tangent2End: CGPoint(x: x, y: y), radius: radius)
    path.addLine(to: CGPoint(x: x, y: y - radius))
    path.addQuadCurve(to: CGPoint(x: x + 5, y: y), control: CGPoint(x: x, y: y - 4))
    path.addQuadCurve(to: CGPoint(x: x - 6, y: y - 3), control: CGPoint(x: x - 2, y: y))
    path.addQuadCurve(to: CGPoint(x: x - radius, y: y), control: CGPoint(x: x - 10, y: y))
    path.addArc(
      tangent1End: CGPoint(x: left, y: y), tangent2End: CGPoint(x: left, y: top), radius: radius)
    path.addArc(
      tangent1End: CGPoint(x: left, y: top), tangent2End: CGPoint(x: x, y: top), radius: radius)
    path.closeSubpath()
    return mine
      ? path : path.applying(CGAffineTransform(a: -1, b: 0, c: 0, d: 1, tx: rect.midX * 2, ty: 0))
  }
}
struct Bubble: View {
  let id: String
  let turn: Turn
  let maximumWidth: CGFloat
  var message: Row { turn.message }
  @ObservedObject var store = app.store
  var mine: Bool { message.isOwnMessage }
  var fields: Row { ["botId": id, "messageId": message.uid] }
  var body: some View {
    let group = store.current.group
    let from = message.row("from")
    let reactions = message.strings("reactions")
    HStack(alignment: .bottom, spacing: 9) {
      if mine {
        Spacer(minLength: 38)
      } else if group {
        Portrait(bot: store.bots.first { $0.uid == from.str("botId") } ?? store.current, size: 28)
          .opacity(turn.last ? 1 : 0)
      }
      VStack(alignment: mine ? .trailing : .leading, spacing: 4) {
        if turn.first && !from.isEmpty {
          Text(from.str("name")).font(.caption).foregroundStyle(.secondary).padding(.leading, 10)
        }
        if turn.first && !message.row("to").isEmpty {
          Text("To " + message.row("to").str("name")).font(.caption).foregroundStyle(.secondary)
            .padding(.leading, 10)
        }
        if let quote = message["replyTo"] as? Row {
          Label(quote.str("text"), systemImage: "arrowshape.turn.up.left")
            .lineLimit(2).foregroundStyle(.secondary)
        }
        if let forwarded = message["forwarded"] as? Row {
          Label(
            "Forwarded from " + forwarded.str("author"), systemImage: "arrowshape.turn.up.right"
          )
          .font(.caption).foregroundStyle(.secondary)
          Text(forwarded.str("text")).textSelection(.enabled)
        }
        if message["draft"] == nil && !message.str("text").isEmpty
          && !message.rows("cards").contains(where: {
            ["page", "copyDraft"].contains($0.str("kind"))
              || (["approval", "template"].contains($0.str("kind")) && $0.str("state") == "waiting")
          })
        {
          Text(message.str("text").messageText)
            .environment(
              \.openURL,
              OpenURLAction { url in
                guard ["https", "http", "mailto"].contains(url.scheme?.lowercased()) else {
                  store.notice = "Only web and email links can be opened from messages."
                  return .discarded
                }
                return .systemAction
              }
            )
            .textSelection(.enabled).lineSpacing(1)
            .font(.system(size: 14))
            .foregroundStyle(message.str("role") == "error" ? .red : mine ? Color.white : .primary)
            .tint(mine ? .white : .blue)
            .padding(.horizontal, 13).padding(.vertical, 7)
            .background(
              mine ? Color.blue : Color.primary.opacity(0.09),
              in: ChatBubble(mine: mine, tail: turn.last)
            )
            .help(message.date.formatted())
        }
        ForEach(message.rows("attachments") + message.rows("files"), id: \.selfPath) { file in
          Button {
            store.saveFile(store.current.group ? "shared" : id, file.selfPath)
          } label: {
            Label(file.str("name"), systemImage: "arrow.down.doc.fill")
              .padding(.horizontal, 12).padding(.vertical, 8)
              .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 13))
          }.buttonStyle(.plain).help("Save a Copy…")
        }
        if message.flag("edited") { Text("Edited").font(.caption).foregroundStyle(.secondary) }
        if let draft = message["draft"] as? Row {
          MessageDraft(fields: fields, draft: draft)
        }
        ForEach(message.rows("cards"), id: \.uid) { card in
          if card.str("kind") == "copyDraft" {
            CopyDraft(data: card.row("data"))
          }
          if card.str("kind") == "approval" {
            Approval(bot: id, message: message.uid, card: card)
          }
          if ["memo", "voiceChat"].contains(card.str("kind")) {
            VoiceClip(id: id, card: card)
          }
          if card.str("kind") == "page" {
            Button {
              store.dialog = Dialog(
                "page",
                [
                  "botId": id, "id": card.row("data").str("page"),
                  "title": card.row("data").str("title"),
                ])
            } label: {
              Label(card.row("data").str("title"), systemImage: "doc.richtext")
                .padding(.horizontal, 12).padding(.vertical, 9)
                .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 13))
            }.buttonStyle(.plain).help("Open Page")
          }
          if card.str("kind") == "result" {
            Text(card.row("data").str("title")).bold()
            Text(card.row("data").str("text")).textSelection(.enabled)
          }
          if card.str("kind") == "template" {
            ShareCopy(bot: id, message: message.uid, card: card)
          }
          if card.str("kind") == "outgoing" && card.str("state") == "waiting" {
            Button("Review Draft…") {
              store.dialog = Dialog("outgoing", ["id": id, "messageId": message.uid, "card": card])
            }
          }
          if card.str("state") == "waiting" {
            if ["connect", "signed-out"].contains(card.str("kind")) {
              let connector = card.str("kind") == "connect"
              HStack {
                Button("Later") {
                  decide(
                    "card.decide", ["cardId": card.uid, "choice": connector ? "later" : "dismiss"])
                }
                Button("Open Apps…") { store.dialog = Dialog("apps") }
                Button("Continue") {
                  decide(
                    "card.decide",
                    ["cardId": card.uid, "choice": connector ? "connected" : "reconnect"])
                }.help("Continue after connecting \(card.row("data").str("name")) in Apps.")
              }
            }
            if !card.strings("filters").isEmpty {
              Text(card.strings("filters").joined(separator: "\n")).textSelection(.enabled)
            }
            if ["form", "secret"].contains(card.str("kind")) {
              Button("Review Request…") {
                store.dialog = Dialog("vault", ["id": id, "messageId": message.uid, "card": card])
              }
            }
            if card.str("kind") == "takeover" {
              let step = card.row("data")
              let host = store.hosts.first {
                step.str("hostId").isEmpty
                  ? $0.str("name") == step.str("computer") : $0.uid == step.str("hostId")
              }
              Text(step.str("step"))
              HStack {
                Button("Skip") { decide("card.decide", ["cardId": card.uid, "choice": "skip"]) }
                if let host, !host.flag("self"), host.str("screen") == "ready" {
                  Button("View Screen") { store.dialog = Dialog("screen", host) }
                }
                Button("Done") { decide("card.decide", ["cardId": card.uid, "choice": "done"]) }
              }
            }
            HStack {
              ForEach(choices[card.str("kind")] ?? [], id: \.self) { choice in
                Button(choice.capitalized) {
                  decide("card.decide", ["cardId": card.uid, "choice": choice])
                }
              }
            }
          }
        }
      }.overlay(alignment: mine ? .topLeading : .topTrailing) {
        if !reactions.isEmpty {
          HStack(spacing: 2) {
            ForEach(reactions, id: \.self) { emoji in Button(emoji) { react(emoji) } }
          }.buttonStyle(.plain).padding(4)
            .background(Color(nsColor: .controlBackgroundColor), in: Capsule())
            .shadow(color: .black.opacity(0.15), radius: 2, y: 1).offset(x: mine ? -8 : 8, y: -14)
        }
      }.padding(.top, reactions.isEmpty ? (turn.first ? 6 : 0) : 14)
        .contextMenu {
          Button("Reply") {
            store.drafts[id, default: Draft()].reply = .init(replyingTo: message)
            store.focusComposer()
          }
          .disabled(
            store.drafts[id]?.edit != nil || store.sending.contains(id),
            reason: "Finish the current edit or send first.")
          if !message.words.isEmpty {
            Button("Copy") {
              NSPasteboard.general.clearContents()
              NSPasteboard.general.setString(message.words, forType: .string)
            }
            Menu("Forward to") {
              let others = store.bots.filter {
                $0.uid != id && store.teamHold($0.uid) == nil
              }
              if others.isEmpty {
                Text("No other bots")
              }
              ForEach(others, id: \.uid) { bot in
                Button(store.name(bot)) {
                  let author =
                    mine
                    ? store.state.str("user")
                    : from.isEmpty ? store.name(store.current) : from.str("name")
                  store.perform {
                    try await store.command(
                      "bot.send",
                      [
                        "botId": bot.uid, "text": "", "uploads": [],
                        "forwarded": ["author": author, "text": message.words],
                      ])
                  }
                }
              }
            }
          }
          if !store.current.group {
            Menu("React") {
              ForEach(["👍", "❤️", "😂", "😮", "😢", "🙏"], id: \.self) { emoji in
                Button(emoji) { react(emoji) }
              }
            }
            if mine {
              Button("Edit") {
                store.drafts[id, default: Draft()].edit = .init(message)
                store.focusComposer()
              }
              .disabled(
                store.sending.contains(id) || store.drafts[id]?.edit != nil,
                reason: "Finish the current edit or send first.")
              Button("Delete…", role: .destructive) { store.dialog = Dialog("message", fields) }
            }
          }
        }
        .frame(maxWidth: maximumWidth, alignment: mine ? .trailing : .leading)
        .fixedSize(horizontal: false, vertical: true)
      if !mine { Spacer(minLength: 38) }
    }
  }
  let choices = [
    "newBot": ["dismiss", "add"], "emailClaim": ["dismiss", "claim"],
    "suggested-routine": ["dismiss", "add"],
  ]
  func react(_ emoji: String) { decide("message.react", ["emoji": emoji]) }
  func decide(_ type: String, _ extra: Row) {
    let request = fields.merging(extra) { _, new in new }
    store.perform { try await store.command(type, request) }
  }
}
extension Dictionary where Key == String, Value == Any {
  var isOwnMessage: Bool { str("role") == "user" && row("from").isEmpty }
  var groupNote: String? {
    let from = row("from").str("name")
    let text = str("text")
    if str("role") == "error" && from.isEmpty { return text }
    guard let passed = self["passed"] as? Row else { return nil }
    let names = passed.rows("to").map { $0.str("name") }.formatted(.list(type: .and))
    return "\(from) passed this to \(names)" + (text.isEmpty ? "" : "\n" + text)
  }
  // The runtime keeps a separate body for drafts and forwarded messages.
  // A files card's text is just a fallback for clients without file support.
  var words: String {
    guard self["files"] == nil else { return "" }
    let draft = row("draft").str("text")
    if !draft.isEmpty { return draft }
    return str("text").isEmpty ? row("forwarded").str("text") : str("text")
  }
  var excerpt: String {
    let body = words
    if !body.isEmpty { return body }
    return (rows("attachments") + rows("files")).map { $0.str("name") }.joined(separator: ", ")
  }
  var selfPath: String { str("path") }
}
