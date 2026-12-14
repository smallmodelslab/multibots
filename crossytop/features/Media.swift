import AVFoundation
import WebRTC

@MainActor final class Microphone: ObservableObject {
  @Published private(set) var recording = false
  private var recorder: AVAudioRecorder?
  private var request: UUID?

  func start() async throws {
    guard request == nil && !recording else { return }
    let id = UUID()
    request = id
    let allowed = await AVCaptureDevice.requestAccess(for: .audio)
    guard request == id else { return }
    request = nil
    guard allowed else {
      throw CrossyChannel.Failure("Allow microphone access in System Settings.")
    }
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(
      UUID().uuidString + ".wav")
    let input = try AVAudioRecorder(
      url: url,
      settings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 24000, AVNumberOfChannelsKey: 1,
        AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
      ])
    guard input.record() else {
      input.deleteRecording()
      throw CrossyChannel.Failure(
        "Couldn’t start recording. Check the microphone in System Settings.")
    }
    recorder = input
    recording = true
  }
  func finish() throws -> String {
    guard let recorder else { throw CrossyChannel.Failure("No recording is in progress.") }
    recorder.stop()
    defer { discard() }
    return try Data(contentsOf: recorder.url).base64EncodedString()
  }

  func discard() {
    request = nil
    guard let recorder else { return }
    if recorder.isRecording { recorder.stop() }
    if !recorder.deleteRecording() {
      desktopLog.error("Couldn’t delete the temporary microphone recording.")
    }
    self.recorder = nil
    recording = false
  }
}

extension Conversations {
  var dictationHold: String? {
    guard let host = hosts.first(where: { $0.uid == current.str("server") }), host.flag("online")
    else { return "Connect the computer running \(name(current)) to dictate." }
    if host.flag("cloud") { return "Choose one of your computers under Runs on to dictate." }
    if !host.strings("can").contains("voice:hears") {
      return "Sign in with ChatGPT or add a transcription model in Settings on \(host.str("name"))."
    }
    return nil
  }
}

extension Conversation {
  var dictating: Bool { pendingDictation || mic.recording }

  var dictate: some View {
    let label = mic.recording ? "Stop and Transcribe" : "Dictate"
    let hold =
      pendingDictation ? "Waiting for dictation…" : mic.recording ? nil : store.dictationHold
    return Button {
      pendingDictation = true
      store.perform {
        defer { pendingDictation = false }
        guard store.selected == id else { return }
        if mic.recording {
          let audio = try mic.finish()
          guard
            let text = try await store.feature("voice", "transcribe", ["audio": audio], bot: id)
              as? String
          else { throw CrossyChannel.Failure("The voice service returned no transcript.") }
          let draft = store.drafts[id]?.text ?? ""
          let space = draft.last?.isWhitespace == false && text.first?.isWhitespace == false
          store.drafts[id, default: Draft()].text += (space ? " " : "") + text
        } else {
          try await mic.start()
          if store.selected != id { mic.discard() }
        }
      }
    } label: {
      if pendingDictation {
        ProgressView().controlSize(.small)
      } else {
        Image(systemName: mic.recording ? "stop.fill" : "waveform").frame(width: 16, height: 21)
      }
    }
    .accessibilityLabel(label).disabled(hold != nil).help(hold ?? label)
  }
}

@MainActor final class MediaSession: NSObject, ObservableObject, RTCDataChannelDelegate {
  static let factory: RTCPeerConnectionFactory = {
    RTCInitializeSSL()
    return RTCPeerConnectionFactory(
      encoderFactory: RTCDefaultVideoEncoderFactory(),
      decoderFactory: RTCDefaultVideoDecoderFactory())
  }()
  @Published var status = "Connecting…"
  @Published var muted = false
  @Published var controlling = false
  @Published private(set) var refusal = ""
  @Published var remoteSize = CGSize.zero
  private var serial = 2
  @Published var pushToTalk = false
  let video = FrameSink()
  var track: RTCAudioTrack?
  private var peer: RTCPeerConnection?
  private var control: RTCDataChannel?
  private var player: AVAudioPlayer?
  private var stopCommand: (String, Row)?
  private var ended = false
  func close() {
    ended = true
    controlling = false
    control?.close()
    peer?.close()
    player?.stop()
    peer = nil
    control = nil
    track = nil
    if let (type, fields) = stopCommand {
      stopCommand = nil
      app.store.perform { try await app.store.command(type, fields) }
    }
  }
  func start(_ dialog: Dialog) async {
    let screen = dialog.kind == "screen"
    let id = dialog.item.uid
    do {
      if !screen {
        guard await AVCaptureDevice.requestAccess(for: .audio) else {
          throw CrossyChannel.Failure("Allow microphone access in System Settings.")
        }
      }
      guard !ended else { return }
      let config = RTCConfiguration()
      config.sdpSemantics = .unifiedPlan
      let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
      guard
        let conn = Self.factory.peerConnection(
          with: config, constraints: constraints, delegate: nil)
      else {
        throw CrossyChannel.Failure("WebRTC unavailable.")
      }
      peer = conn
      if screen {
        let transceiver = RTCRtpTransceiverInit()
        transceiver.direction = .recvOnly
        conn.addTransceiver(of: .video, init: transceiver)
        conn.addTransceiver(of: .audio, init: transceiver)
        control = conn.dataChannel(
          forLabel: "control", configuration: RTCDataChannelConfiguration())
        control?.delegate = self
      } else {
        let audio = Self.factory.audioTrack(withTrackId: "microphone")
        track = audio
        conn.add(audio, streamIds: ["voice"])
      }
      let offer = try await conn.offer(for: constraints)
      try await conn.setLocalDescription(offer)
      guard !ended else { return }
      let own = dialog.item.str("voiceKind") == "own"
      let payload: Row = [
        screen ? "hostId" : "botId": id, "sdp": own ? NSNull() as Any : offer.sdp,
      ]
      // Dismissing the sheet cancels its task. Keep the creation reply so
      // close() can end a session that was still starting when we left.
      let answer = try await Task { @MainActor in
        try await app.store.command(screen ? "screen.view" : "voice.start", payload) as? Row ?? [:]
      }.value
      stopCommand =
        screen
        ? ("screen.close", ["hostId": id, "session": answer.str("session")])
        : ("voice.stop", ["botId": id, "callId": answer.str("callId")])
      guard !ended else {
        close()
        return
      }
      if !screen && answer.str("sdp").isEmpty {
        conn.close()
        peer = nil
        track = nil
        status = "Connected"
        pushToTalk = true
        while !ended {
          let reply =
            try await app.store.command(
              "voice.listen", ["botId": id, "callId": answer.str("callId")]) as? Row
            ?? [:]
          if ended || reply.flag("ended") { break }
          if let data = Data(base64Encoded: reply.row("clip").str("audio")), !data.isEmpty {
            player = try AVAudioPlayer(data: data)
            player?.play()
            while player?.isPlaying == true { try await Task.sleep(nanoseconds: 100_000_000) }
          }
        }
        status = "Call ended"
        close()
        return
      }
      try await conn.setRemoteDescription(
        RTCSessionDescription(type: .answer, sdp: answer.str("sdp")))
      if screen {
        (conn.receivers.compactMap { $0.track as? RTCVideoTrack }.first)?.add(video)
        for _ in 0..<150 {
          if ended { return }
          if control?.readyState == .open { break }
          try await Task.sleep(nanoseconds: 100_000_000)
        }
        guard control?.readyState == .open else {
          throw CrossyChannel.Failure("The screen didn’t connect.")
        }
        try send([
          "id": 1, "type": "request", "op": "quality", "fps": 0, "scale": 1, "local_cursor": false,
        ])
        try send(["id": 2, "type": "request", "op": "stream", "video": true, "audio": false])
      }
      while !ended {
        switch conn.connectionState {
        case .connected: status = "Connected"
        case .failed, .closed:
          status = "Disconnected"
          close()
          return
        default: status = "Connecting…"
        }
        try await Task.sleep(nanoseconds: 500_000_000)
      }
    } catch {
      desktopLog.error("Media session ended: \(error.localizedDescription)")
      status = error.localizedDescription
      close()
    }
  }
  nonisolated func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
    if dataChannel.readyState == .closed {
      Task { @MainActor in
        guard !self.ended else { return }
        self.close()
        self.status = "Disconnected"
      }
    }
  }
  nonisolated func dataChannel(
    _ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer
  ) {
    guard let row = try? JSONSerialization.jsonObject(with: buffer.data) as? Row else { return }
    if row.str("type") == "status" {
      let size = row.row("screen").isEmpty ? row : row.row("screen")
      let bounds = CGSize(width: size.num("width"), height: size.num("height"))
      Task { @MainActor in self.remoteSize = bounds }
    } else if row.str("type") == "reply" && !row.flag("ok") {
      let id = row.num("id")
      let reason = row.str("error")
      Task { @MainActor in self.refused(id, reason) }
    }
  }
  private func refused(_ id: Int, _ reason: String) {
    guard !ended else { return }
    let message = reason.isEmpty ? "The remote computer refused the screen request." : reason
    desktopLog.error("Screen request \(id) failed: \(message)")
    if id == 1 || id == 2 {
      status = message
      close()
    } else {
      controlling = false
      refusal = message
    }
  }
  func take(_ host: String) async throws {
    guard let session = stopCommand?.1.str("session"), !ended else { return }
    try await app.store.command(
      "feature",
      ["feature": "takeover", "hostId": host, "name": "take", "input": ["session": session]])
    refusal = ""
    controlling = !ended
  }
  func input(_ events: [Row]) {
    guard controlling, !ended, control?.readyState == .open else { return }
    serial += 1
    do { try send(["id": serial, "type": "request", "op": "input", "events": events]) } catch {
      refused(serial, error.localizedDescription)
    }
  }
  private func send(_ request: Row) throws {
    let bytes = try JSONSerialization.data(withJSONObject: request)
    guard control?.sendData(RTCDataBuffer(data: bytes, isBinary: false)) == true else {
      throw CrossyChannel.Failure("Couldn’t send the screen request to the remote computer.")
    }
  }
  func hear(_ audio: String, id: String) {
    guard let call = stopCommand?.1.str("callId") else { return }
    app.store.perform {
      try await app.store.command("voice.hear", ["botId": id, "callId": call, "audio": audio])
    }
  }
}
// The macOS WebRTC binary exports the frame protocol but no video view.
// Feed the system display layer directly and drop frames under back pressure.
final class FrameSink: NSObject, RTCVideoRenderer {
  let display = AVSampleBufferDisplayLayer()
  func setSize(_ size: CGSize) {}
  func renderFrame(_ frame: RTCVideoFrame?) {
    guard let frame, display.isReadyForMoreMediaData else { return }
    let pixels: CVPixelBuffer
    if let native = frame.buffer as? RTCCVPixelBuffer {
      pixels = native.pixelBuffer
    } else {
      let yuv = frame.buffer.toI420()
      var output: CVPixelBuffer?
      guard
        CVPixelBufferCreate(
          nil, Int(yuv.width), Int(yuv.height), kCVPixelFormatType_420YpCbCr8Planar,
          nil, &output) == kCVReturnSuccess, let output
      else { return }
      CVPixelBufferLockBaseAddress(output, [])
      for (plane, source, stride) in [
        (0, yuv.dataY, yuv.strideY), (1, yuv.dataU, yuv.strideU), (2, yuv.dataV, yuv.strideV),
      ] {
        let dest = CVPixelBufferGetBaseAddressOfPlane(output, plane)!
        for row in 0..<CVPixelBufferGetHeightOfPlane(output, plane) {
          memcpy(
            dest + row * CVPixelBufferGetBytesPerRowOfPlane(output, plane),
            source + row * Int(stride),
            CVPixelBufferGetWidthOfPlane(output, plane))
        }
      }
      CVPixelBufferUnlockBaseAddress(output, [])
      pixels = output
    }
    var format: CMVideoFormatDescription?
    CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: nil, imageBuffer: pixels, formatDescriptionOut: &format)
    var timing = CMSampleTimingInfo(
      duration: .invalid, presentationTimeStamp: .zero, decodeTimeStamp: .invalid)
    var sample: CMSampleBuffer?
    guard let format,
      CMSampleBufferCreateReadyWithImageBuffer(
        allocator: nil, imageBuffer: pixels, formatDescription: format, sampleTiming: &timing,
        sampleBufferOut: &sample) == noErr, let sample
    else { return }
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true)
      as? [NSMutableDictionary]
    {
      attachments.first?[kCMSampleAttachmentKey_DisplayImmediately] = true
    }
    display.enqueue(sample)
  }
}
final class ScreenView: NSView {
  weak var session: MediaSession?
  override var acceptsFirstResponder: Bool { session?.controlling == true }
  override var isFlipped: Bool { true }
  private func point(_ event: NSEvent, _ extra: [Row] = []) {
    guard let session, session.controlling else { return }
    let size = session.remoteSize
    guard size.width > 0, size.height > 0 else { return }
    let p = convert(event.locationInWindow, from: nil)
    let scale = min(bounds.width / size.width, bounds.height / size.height)
    guard scale > 0 else { return }
    let x = max(0, min(size.width - 1, (p.x - bounds.midX) / scale + size.width / 2))
    let y = max(0, min(size.height - 1, (p.y - bounds.midY) / scale + size.height / 2))
    session.input([["type": "move", "x": Int(x), "y": Int(y)]] + extra)
  }
  private func button(_ event: NSEvent, _ name: String, _ down: Bool) {
    if down { window?.makeFirstResponder(self) }
    point(event, [["type": "button", "button": name, "down": down]])
  }
  override func mouseDown(with event: NSEvent) { button(event, "left", true) }
  override func mouseUp(with event: NSEvent) { button(event, "left", false) }
  override func rightMouseDown(with event: NSEvent) { button(event, "right", true) }
  override func rightMouseUp(with event: NSEvent) { button(event, "right", false) }
  override func mouseDragged(with event: NSEvent) { point(event) }
  override func rightMouseDragged(with event: NSEvent) { point(event) }
  override func mouseMoved(with event: NSEvent) { point(event) }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: bounds, options: [.activeInKeyWindow, .mouseMoved, .inVisibleRect], owner: self))
  }
  override func scrollWheel(with event: NSEvent) {
    point(
      event,
      [["type": "scroll", "dx": Int(event.scrollingDeltaX), "dy": Int(event.scrollingDeltaY)]])
  }
  override func keyDown(with event: NSEvent) {
    let keys: [UInt16: String] = [
      36: "enter", 48: "tab", 51: "backspace", 53: "escape", 117: "delete",
      123: "left", 124: "right", 125: "down", 126: "up",
    ]
    if let key = keys[event.keyCode] {
      session?.input([true, false].map { ["type": "key", "key": key, "down": $0] })
    } else if let text = event.characters,
      !text.isEmpty && event.modifierFlags.intersection([.command, .control]).isEmpty
    {
      session?.input([["type": "text", "text": text]])
    } else {
      super.keyDown(with: event)
    }
  }
}
struct VideoSurface: NSViewRepresentable {
  let session: MediaSession
  func makeNSView(context: Context) -> ScreenView {
    let view = ScreenView()
    view.session = session
    view.wantsLayer = true
    let display = session.video.display
    display.videoGravity = .resizeAspect
    display.frame = view.bounds
    display.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]
    view.layer?.addSublayer(display)
    return view
  }
  func updateNSView(_ view: ScreenView, context: Context) {}
}
struct CallView: View {
  let dialog: Dialog
  @StateObject private var session = MediaSession()
  @StateObject private var mic = Microphone()
  var body: some View {
    VStack(spacing: 15) {
      if dialog.kind == "screen" {
        VideoSurface(session: session).frame(
          minWidth: 520, idealWidth: 820, minHeight: 310, idealHeight: 510)
      } else {
        Avatar(bot: dialog.item, size: 110)
      }
      Text(dialog.item.str("name")).font(.title2.bold())
      Text(session.status).foregroundStyle(.secondary)
      if !session.refusal.isEmpty {
        Text(session.refusal).foregroundStyle(.red).textSelection(.enabled)
      }
      HStack {
        if dialog.kind != "screen" && session.status == "Connected" {
          if session.pushToTalk {
            Button(mic.recording ? "Send Audio" : "Speak") {
              app.store.perform {
                if mic.recording {
                  session.hear(try mic.finish(), id: dialog.item.uid)
                } else {
                  try await mic.start()
                }
              }
            }
          } else {
            Button(session.muted ? "Unmute" : "Mute") {
              session.muted.toggle()
              session.track?.isEnabled = !session.muted
            }
          }
        }
        if dialog.kind == "screen" && !dialog.item.flag("self") && session.status == "Connected" {
          if session.controlling {
            Text("You have control")
          } else if dialog.item.strings("can").contains("takeover") {
            Button("Take Control") { app.store.perform { try await session.take(dialog.item.uid) } }
          }
        }
        Button("End") { app.store.dialog = nil }.tint(.red).keyboardShortcut(.cancelAction)
      }
    }.padding(24).frame(minWidth: 320)
      .task { await session.start(dialog) }.onChange(of: session.status) { status in
        if status != "Connected" { mic.discard() }
      }.onDisappear {
        mic.discard()
        session.close()
      }
  }
}

struct VoiceClip: View {
  let id: String
  let card: Row
  @State var audio: AVAudioPlayer?
  @State var turns = [Row]()
  var body: some View {
    let memo = card.str("kind") == "memo"
    Button(memo ? "Play Voice Memo" : "Show Transcript") {
      app.store.perform {
        let result = try await app.store.feature(
          "voice", memo ? "memo" : "chat", ["id": card.row("data").uid], bot: id)
        if let clip = result as? Row, let data = Data(base64Encoded: clip.str("audio")) {
          audio = try AVAudioPlayer(data: data)
          audio?.play()
        } else {
          turns = result as? [Row] ?? []
        }
      }
    }.onDisappear { audio?.stop() }
    ForEach(turns.indices, id: \.self) { i in
      Text(turns[i].str("role").capitalized + " · " + turns[i].str("text")).textSelection(.enabled)
    }
  }
}
