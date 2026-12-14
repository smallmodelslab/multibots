// Put this at the end of a list and give it the page cursor as its identity.
// SwiftUI cancels the request when the query changes or the list goes away.
struct NextPage: View {
  let load: () async throws -> Void
  @State private var visible = false
  @State private var failure = ""

  var body: some View {
    if !failure.isEmpty {
      VStack {
        Text(failure).foregroundStyle(.red).textSelection(.enabled)
        Button("Retry") { failure = "" }
      }
    } else if #available(macOS 15, *) {
      indicator.onScrollVisibilityChange(threshold: 0.1) { visible = $0 }
        .task(id: visible) { if visible { await fetch() } }
    } else {
      indicator.task { await fetch() }
    }
  }

  private var indicator: some View {
    ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(6)
  }

  private func fetch() async {
    do { try await load() } catch {
      guard !Task.isCancelled else { return }
      desktopLog.error("Fetching more results: \(error.localizedDescription)")
      failure = error.localizedDescription
    }
  }
}
