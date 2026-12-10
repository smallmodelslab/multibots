import AppKit
import Carbon
import SQLite3
import Security

// Multibots Messages: the one part of Multibots that reads the user's
// Messages and sends from it, for the runtime (src/runtime/imessage.ts).
// macOS grants Full Disk Access and Automation to an app by its signature, so
// they are given to this small app rather than to the runtime, whose place
// changes with every update and whose bots' shells would have them too.
//
// Run by the runtime, it reads one request, JSON, on its stdin, answers it
// with one line of JSON on its stdout, and ends:
//
// - {"type":"access"}: whether it can read Messages, and may send from it.
// - {"type":"ask"}: opens Messages, in the background, and has macOS ask the
//   user whether it may send from it.
// - {"type":"query","database":"messages"|"contacts","sql","params"}: the
//   rows the SQL reads, of the user's Contacts' every account.
// - {"type":"send","chat"|"address","text"}: sends a text to a conversation
//   by its guid, or to a number or an email address over iMessage.

typealias Json = [String: Any]

struct Failure: Error {
  let message: String
  // The AppleScript error's number, for a text that failed to send.
  var code: Int?
}

// Until it answers for itself, macOS takes a program for a part of what
// started it: the runtime, whose grants these must not be. It starts itself
// again in its own place, the same process, answering for itself.
func answerForItself() {
  let mark = "MULTIBOTS_MESSAGES_ITSELF"
  if getenv(mark) != nil { return }
  typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
  guard
    let symbol = dlsym(
      UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim"),
    let path = Bundle.main.executablePath
  else { return }
  setenv(mark, "1", 1)
  var attributes: posix_spawnattr_t?
  posix_spawnattr_init(&attributes)
  posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC))
  _ = unsafeBitCast(symbol, to: Disclaim.self)(&attributes, 1)
  var arguments: [UnsafeMutablePointer<CChar>?] = [strdup(path), nil]
  var pid: pid_t = 0
  // Returns only when it fails.
  posix_spawn(&pid, path, nil, &attributes, &arguments, environ)
}

// The team that signed this app, none for a build from source.
func ownTeam() -> String? {
  var code: SecCode?
  var fixed: SecStaticCode?
  var info: CFDictionary?
  guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
    SecCodeCopyStaticCode(code, [], &fixed) == errSecSuccess, let fixed,
    SecCodeCopySigningInformation(
      fixed, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess
  else { return nil }
  return (info as? Json)?[kSecCodeInfoTeamIdentifier as String] as? String
}

// It answers only the runtime of the same team, so a bot's shell, or anything
// else of the user's, can't simply run it; a build from source, no one.
func startedByRuntime() -> Bool {
  guard let team = ownTeam() else { return false }
  var code: SecCode?
  var requirement: SecRequirement?
  let parent = [kSecGuestAttributePid: getppid()] as CFDictionary
  let asked =
    "anchor apple generic and identifier \"com.multibots.runtime\""
    + " and certificate leaf[subject.OU] = \"\(team)\""
  return SecCodeCopyGuestWithAttributes(nil, parent, [], &code) == errSecSuccess
    && SecRequirementCreateWithString(asked as CFString, [], &requirement) == errSecSuccess
    && code.map { SecCodeCheckValidity($0, [], requirement) == errSecSuccess } ?? false
}

let home = URL(fileURLWithPath: ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory())
let messagesDatabase = home.appendingPathComponent("Library/Messages/chat.db")

func contactsDatabases() -> [URL] {
  let folder = home.appendingPathComponent("Library/Application Support/AddressBook")
  let sources = folder.appendingPathComponent("Sources")
  let accounts =
    (try? FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil))
    ?? []
  return ([folder] + accounts).map { $0.appendingPathComponent("AddressBook-v22.abcddb") }
    .filter { FileManager.default.fileExists(atPath: $0.path) }
}

// What a message says. Newer ones keep it only as an archived attributed
// string (`attributedBody`, a typedstream), whose string follows its class's
// name as its length and its UTF-8. The mark that stands for an attachment is
// left out.
func said(_ text: String?, _ body: Data?) -> String {
  let found = text.flatMap { $0.isEmpty ? nil : $0 } ?? body.flatMap(archivedString) ?? ""
  return found.replacingOccurrences(of: "\u{FFFC}", with: "")
}

func archivedString(_ data: Data) -> String? {
  let bytes = [UInt8](data)
  let name = [UInt8]("NSString".utf8)
  // An object's plain bytes: a type of one `+`, then how many.
  let typed: [UInt8] = [0x84, 0x01, 0x2B]
  func find(_ wanted: [UInt8], from start: Int) -> Int? {
    guard bytes.count >= wanted.count, start <= bytes.count - wanted.count else { return nil }
    return (start...(bytes.count - wanted.count)).first { at in
      bytes[at] == wanted[0] && bytes[at..<(at + wanted.count)].elementsEqual(wanted)
    }
  }
  guard let named = find(name, from: 0), let type = find(typed, from: named + name.count)
  else { return nil }
  var at = type + typed.count
  func number(_ size: Int) -> Int? {
    guard at + size <= bytes.count else { return nil }
    defer { at += size }
    return (0..<size).reduce(0) { $0 | Int(bytes[at + $1]) << (8 * $1) }
  }
  guard let first = number(1) else { return nil }
  let length = first == 0x81 ? number(2) : first == 0x82 ? number(4) : first
  guard let length, length <= bytes.count - at else { return nil }
  return String(bytes: bytes[at..<(at + length)], encoding: .utf8)
}

func column(_ value: OpaquePointer?) -> String? {
  sqlite3_value_text(value).map { String(cString: $0) }
}

func open(_ url: URL) throws -> OpaquePointer {
  var database: OpaquePointer?
  // Never written to. With nothing else using it, and so no shared memory to
  // join, SQLite opens it read-only only once told that it won't change.
  for options in ["mode=ro", "mode=ro&immutable=1"] {
    let path = url.absoluteString + "?" + options
    let wal = URL(fileURLWithPath: url.path + "-wal")
    if options.contains("immutable"),
      let size = try? wal.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 0
    {
      break
    }
    if sqlite3_open_v2(path, &database, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK,
      sqlite3_exec(database, "SELECT 1 FROM sqlite_master", nil, nil, nil) == SQLITE_OK,
      let database
    {
      sqlite3_busy_timeout(database, 5_000)
      let flags = SQLITE_UTF8 | SQLITE_DETERMINISTIC
      // said(text, attributedBody): what a message says.
      sqlite3_create_function(
        database, "said", 2, flags, nil,
        { context, _, values in
          let body = sqlite3_value_blob(values![1]).map {
            Data(bytes: $0, count: Int(sqlite3_value_bytes(values![1])))
          }
          let text = said(column(values![0]), body)
          sqlite3_result_text(
            context, text, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        }, nil, nil)
      // holds(text, part): whether a text has a part, whatever its case and
      // accents.
      sqlite3_create_function(
        database, "holds", 2, flags, nil,
        { context, _, values in
          let found = column(values![0])?.range(
            of: column(values![1]) ?? "", options: [.caseInsensitive, .diacriticInsensitive])
          sqlite3_result_int(context, found == nil ? 0 : 1)
        }, nil, nil)
      return database
    }
    sqlite3_close(database)
    database = nil
  }
  throw Failure(message: "\(url.lastPathComponent) can't be read.")
}

func rows(_ url: URL, _ sql: String, _ params: [Any]) throws -> [Json] {
  let database = try open(url)
  defer { sqlite3_close(database) }
  var statement: OpaquePointer?
  defer { sqlite3_finalize(statement) }
  func failed() -> Failure { Failure(message: String(cString: sqlite3_errmsg(database))) }
  guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
    throw failed()
  }
  let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
  for (index, param) in params.enumerated() {
    let at = Int32(index + 1)
    switch param {
    case let text as String: sqlite3_bind_text(statement, at, text, -1, copied)
    case let number as NSNumber: sqlite3_bind_double(statement, at, number.doubleValue)
    default: sqlite3_bind_null(statement, at)
    }
  }
  var found: [Json] = []
  while true {
    switch sqlite3_step(statement) {
    case SQLITE_DONE: return found
    case SQLITE_ROW:
      var row: Json = [:]
      for at in 0..<sqlite3_column_count(statement) {
        let name = String(cString: sqlite3_column_name(statement, at))
        switch sqlite3_column_type(statement, at) {
        case SQLITE_INTEGER: row[name] = sqlite3_column_int64(statement, at)
        case SQLITE_FLOAT: row[name] = sqlite3_column_double(statement, at)
        case SQLITE_NULL: row[name] = NSNull()
        default: row[name] = sqlite3_column_text(statement, at).map { String(cString: $0) } ?? ""
        }
      }
      found.append(row)
    default: throw failed()
    }
  }
}

let messagesApp = "com.apple.MobileSMS"

// Whether macOS lets this app send from Messages: it says only while Messages
// is open.
func maySend(asking: Bool) -> String {
  let target = NSAppleEventDescriptor(bundleIdentifier: messagesApp)
  switch Int(
    AEDeterminePermissionToAutomateTarget(
      target.aeDesc, typeWildCard, typeWildCard, asking))
  {
  case 0: return "allowed"
  case errAEEventNotPermitted: return "denied"
  case -1744: return "unasked"
  default: return "unknown"
  }
}

// Opens Messages in the background, unless it is open.
func openMessages() throws {
  if !NSRunningApplication.runningApplications(withBundleIdentifier: messagesApp).isEmpty {
    return
  }
  guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: messagesApp) else {
    throw Failure(message: "This Mac has no Messages app.")
  }
  let how = NSWorkspace.OpenConfiguration()
  how.activates = false
  how.hides = true
  let opened = DispatchSemaphore(value: 0)
  var failure: Error?
  NSWorkspace.shared.openApplication(at: url, configuration: how) { _, error in
    failure = error
    opened.signal()
  }
  if opened.wait(timeout: .now() + 20) == .timedOut || failure != nil {
    throw Failure(message: failure?.localizedDescription ?? "Messages didn't open.")
  }
}

// The text and who it goes to are the script's arguments, never a part of it.
let script = """
  on sendToChat(chatId, body)
    with timeout of 20 seconds
      tell application id "com.apple.MobileSMS" to send body to chat id chatId
    end timeout
  end sendToChat

  on sendToAddress(address, body)
    with timeout of 20 seconds
      tell application id "com.apple.MobileSMS"
        set sender to first account whose service type is iMessage and enabled is true
        send body to participant address of sender
      end tell
    end timeout
  end sendToAddress
  """

func sendText(_ handler: String, _ arguments: [String]) throws {
  var failure: NSDictionary?
  guard let script = NSAppleScript(source: script) else {
    throw Failure(message: "The script that sends can't be read.")
  }
  let call = NSAppleEventDescriptor(
    eventClass: AEEventClass(kASAppleScriptSuite), eventID: AEEventID(kASSubroutineEvent),
    targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID),
    transactionID: AETransactionID(kAnyTransactionID))
  // A script's handlers are kept by their names in lower case.
  call.setDescriptor(
    NSAppleEventDescriptor(string: handler.lowercased()),
    forKeyword: AEKeyword(keyASSubroutineName))
  let list = NSAppleEventDescriptor.list()
  for (index, argument) in arguments.enumerated() {
    list.insert(NSAppleEventDescriptor(string: argument), at: index + 1)
  }
  call.setDescriptor(list, forKeyword: AEKeyword(keyDirectObject))
  script.executeAppleEvent(call, error: &failure)
  if let failure {
    throw Failure(
      message: failure[NSAppleScript.errorMessage] as? String ?? "Messages couldn't send it.",
      code: failure[NSAppleScript.errorNumber] as? Int)
  }
}

func answer(_ request: Json) throws -> Json {
  switch request["type"] as? String {
  case "access":
    return [
      "reads": (try? rows(messagesDatabase, "SELECT 1 FROM message LIMIT 1", [])) != nil,
      "sends": maySend(asking: false),
    ]
  case "ask":
    try openMessages()
    return ["sends": maySend(asking: true)]
  case "query":
    let sql = request["sql"] as? String ?? ""
    let params = request["params"] as? [Any] ?? []
    // An account of Contacts that can't be read leaves the others.
    return [
      "rows": request["database"] as? String == "contacts"
        ? contactsDatabases().flatMap { (try? rows($0, sql, params)) ?? [] }
        : try rows(messagesDatabase, sql, params)
    ]
  case "send":
    guard let text = request["text"] as? String, !text.isEmpty else {
      throw Failure(message: "There is nothing to send.")
    }
    try openMessages()
    if let chat = request["chat"] as? String {
      try sendText("sendToChat", [chat, text])
    } else if let address = request["address"] as? String {
      try sendText("sendToAddress", [address, text])
    } else {
      throw Failure(message: "There is no one to send it to.")
    }
    return ["sent": true]
  default: throw Failure(message: "Multibots Messages can't do that.")
  }
}

func reply(_ answer: Json) -> Never {
  let line = try! JSONSerialization.data(withJSONObject: answer)
  FileHandle.standardOutput.write(line + Data([0x0A]))
  exit(0)
}

answerForItself()
guard startedByRuntime() else {
  reply(["error": "Multibots Messages answers only Multibots' runtime."])
}
do {
  let input = FileHandle.standardInput.readDataToEndOfFile()
  reply(try answer(JSONSerialization.jsonObject(with: input) as? Json ?? [:]))
} catch let failure as Failure {
  reply(["error": failure.message, "code": failure.code as Any? ?? NSNull()])
} catch {
  reply(["error": error.localizedDescription])
}
