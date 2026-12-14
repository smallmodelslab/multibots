struct InspectorItems {
  var libraryRevision: Int?
  var pages = [Row]()
  var pins = [String]()
  var skillsRevision: Int?
  var skills = [Row]()
  var choices = Row()
}

enum InspectorTab: String, CaseIterable {
  case activity = "Activity"
  case library = "Library"
}

struct InspectorView: View {
  @ObservedObject var store = app.store

  var body: some View {
    let bot = store.current
    ScrollView {
      VStack(spacing: 15) {
        Button {
          store.edit(bot)
        } label: {
          VStack(spacing: 9) {
            Portrait(bot: bot, size: 74)
            Text(store.name(bot)).font(.system(size: 18, weight: .medium)).multilineTextAlignment(
              .center)
          }
        }.buttonStyle(.plain).help("Edit \(store.name(bot))")
        if bot.group {
          InspectorSection("Members") {
            ForEach(store.members(bot), id: \.uid) {
              member in
              Button {
                store.select(member.uid)
              } label: {
                HStack {
                  Portrait(bot: member, size: 30)
                  Text(store.name(member))
                  Spacer()
                  Image(systemName: "chevron.right").foregroundStyle(.secondary)
                }.contentShape(Rectangle())
              }.buttonStyle(.plain)
            }
          }
        } else if !bot.isEmpty {
          if store.team(bot.uid) == nil {
            HStack(spacing: 1) {
              ForEach(InspectorTab.allCases, id: \.self) { tab in
                Button {
                  store.inspectorTab = tab
                } label: {
                  Text(tab.rawValue).padding(.horizontal, 10).padding(.vertical, 5)
                    .foregroundStyle(store.inspectorTab == tab ? .primary : .secondary)
                    .background(
                      Color.primary.opacity(store.inspectorTab == tab ? 0.085 : 0), in: Capsule()
                    )
                    .contentShape(Capsule())
                }.buttonStyle(.plain).accessibilityAddTraits(
                  store.inspectorTab == tab ? .isSelected : [])
              }
            }
          }
          if store.inspectorTab == .library || store.team(bot.uid) != nil {
            BotLibrary(bot: bot).id(bot.uid)
          } else {
            BotActivity(bot: bot).id(bot.uid)
          }
        }
      }
      .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 20)
      .frame(maxWidth: .infinity)
    }
  }
}

struct InspectorSection<Content: View>: View {
  let title: String
  let action: (() -> Void)?
  let content: Content

  init(_ title: String, action: (() -> Void)? = nil, @ViewBuilder content: () -> Content) {
    self.title = title
    self.action = action
    self.content = content()
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      HStack {
        Text(title).font(.callout).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
        Spacer()
        if let action {
          Button(action: action) { Image(systemName: "plus") }
            .buttonStyle(.plain).help("New Routine").accessibilityLabel("New Routine")
        }
      }.padding(.horizontal, 9)
      VStack(alignment: .leading, spacing: 14) { content }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 12))
    }
  }
}
