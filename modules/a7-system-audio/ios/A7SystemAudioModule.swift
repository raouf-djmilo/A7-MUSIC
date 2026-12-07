import ExpoModulesCore
import AVFoundation
import AVKit
import MediaPlayer
import UIKit

public final class A7SystemAudioModule: Module {
  static let volumeChangeEvent = "onVolumeChange"
  static let routeChangeEvent = "onRouteChange"

  private var volumeObservation: NSKeyValueObservation?
  private var routeObserver: NSObjectProtocol?
  private var lifecycleRouteObserver: NSObjectProtocol?
  private var interruptionObserver: NSObjectProtocol?
  private var mediaResetObserver: NSObjectProtocol?
  private var hiddenVolumeView: MPVolumeView?
  private weak var cachedVolumeSlider: UISlider?
  private var silentAudioPlayer: AVAudioPlayer?
  private var anchorDesiredActive: Bool = false
  private var lastMixWithOthers: Bool?
  private var lastSessionActive: Bool = false
  private let sessionLock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("A7SystemAudio")

    Events(
      A7SystemAudioModule.volumeChangeEvent,
      A7SystemAudioModule.routeChangeEvent
    )

    OnCreate {
      DispatchQueue.main.async { [weak self] in
        _ = self?.ensureVolumeSliderReady()
      }
      self.sessionLock.lock()
      self.prepareSilentPcmAnchorLocked()
      self.sessionLock.unlock()
      self.setupInterruptionObserver()
    }

    AsyncFunction("activateBackgroundAudioSession") { (mixWithOthers: Bool) in
      self.sessionLock.lock()
      defer { self.sessionLock.unlock() }
      Self.configureNativeAudioSession(
        mixWithOthers: mixWithOthers,
        lastMix: &self.lastMixWithOthers,
        lastActive: &self.lastSessionActive
      )
    }

    AsyncFunction("startNativeSilentAnchor") {
      self.sessionLock.lock()
      defer { self.sessionLock.unlock() }
      // Use consistent non-mixing .playback category matching TrackPlayer so CoreAudio
      // never resets hardware routes and iOS preserves Lock Screen Now Playing priority.
      Self.configureNativeAudioSession(
        mixWithOthers: false,
        lastMix: &self.lastMixWithOthers,
        lastActive: &self.lastSessionActive
      )
      self.anchorDesiredActive = true
      self.startSilentPcmAnchor()
    }

    AsyncFunction("stopNativeSilentAnchor") {
      self.sessionLock.lock()
      defer { self.sessionLock.unlock() }
      self.anchorDesiredActive = false
      self.stopSilentPcmAnchor()
    }

    AsyncFunction("getSystemVolume") { () -> Double in
      let session = AVAudioSession.sharedInstance()
      try? session.setActive(true)
      return Double(session.outputVolume)
    }

    AsyncFunction("setSystemVolume") { (level: Double) in
      let clamped = Float(max(0.0, min(1.0, level)))
      DispatchQueue.main.async { [weak self] in
        self?.applySystemVolume(clamped)
      }
    }

    AsyncFunction("getCurrentAudioRoute") { () -> [String: String] in
      return Self.readCurrentRouteDictionary()
    }

    AsyncFunction("presentRoutePicker") {
      DispatchQueue.main.async {
        Self.triggerSystemRoutePicker()
      }
    }

    OnStartObserving(A7SystemAudioModule.volumeChangeEvent) {
      let session = AVAudioSession.sharedInstance()
      try? session.setActive(true)
      self.volumeObservation?.invalidate()
      self.volumeObservation = session.observe(\.outputVolume, options: [.initial, .new]) { [weak self] audioSession, _ in
        let vol = Double(audioSession.outputVolume)
        DispatchQueue.main.async {
          self?.sendEvent(A7SystemAudioModule.volumeChangeEvent, [
            "volume": vol
          ])
        }
      }
    }

    OnStopObserving(A7SystemAudioModule.volumeChangeEvent) {
      self.volumeObservation?.invalidate()
      self.volumeObservation = nil
    }

    OnStartObserving(A7SystemAudioModule.routeChangeEvent) {
      if let prev = self.routeObserver {
        NotificationCenter.default.removeObserver(prev)
      }
      let initialRoute = Self.readCurrentRouteDictionary()
      DispatchQueue.main.async { [weak self] in
        self?.sendEvent(A7SystemAudioModule.routeChangeEvent, initialRoute)
      }
      self.routeObserver = NotificationCenter.default.addObserver(
        forName: AVAudioSession.routeChangeNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.sendEvent(
          A7SystemAudioModule.routeChangeEvent,
          Self.readCurrentRouteDictionary()
        )
      }
    }

    OnStopObserving(A7SystemAudioModule.routeChangeEvent) {
      if let prev = self.routeObserver {
        NotificationCenter.default.removeObserver(prev)
        self.routeObserver = nil
      }
    }

    OnDestroy {
      self.volumeObservation?.invalidate()
      self.volumeObservation = nil
      if let prev = self.routeObserver {
        NotificationCenter.default.removeObserver(prev)
        self.routeObserver = nil
      }
      if let prevLifeRoute = self.lifecycleRouteObserver {
        NotificationCenter.default.removeObserver(prevLifeRoute)
        self.lifecycleRouteObserver = nil
      }
      if let prevInt = self.interruptionObserver {
        NotificationCenter.default.removeObserver(prevInt)
        self.interruptionObserver = nil
      }
      if let prevReset = self.mediaResetObserver {
        NotificationCenter.default.removeObserver(prevReset)
        self.mediaResetObserver = nil
      }
      self.stopSilentPcmAnchor()
      DispatchQueue.main.async { [weak self] in
        self?.cachedVolumeSlider = nil
        self?.hiddenVolumeView?.removeFromSuperview()
        self?.hiddenVolumeView = nil
      }
    }

    View(A7RoutePickerView.self) {
      Prop("prioritizesVideoDevices") { (view, value: Bool) in
        view.setPrioritizesVideoDevices(value)
      }
    }
  }

  private static func activeKeyWindow() -> UIWindow? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    for scene in scenes {
      if let key = scene.windows.first(where: { $0.isKeyWindow }) {
        return key
      }
    }
    return scenes.first?.windows.first
  }

  @discardableResult
  private func ensureVolumeSliderReady() -> UISlider? {
    let volumeView: MPVolumeView
    if let existing = self.hiddenVolumeView {
      volumeView = existing
    } else {
      let created = MPVolumeView(frame: CGRect(x: 0, y: 0, width: 120, height: 30))
      created.showsRouteButton = false
      created.showsVolumeSlider = true
      created.alpha = 0.0001
      created.isUserInteractionEnabled = false
      self.hiddenVolumeView = created
      volumeView = created
    }

    if volumeView.superview == nil, let window = Self.activeKeyWindow() {
      window.addSubview(volumeView)
    }

    volumeView.setNeedsLayout()
    volumeView.layoutIfNeeded()

    if let cached = self.cachedVolumeSlider {
      return cached
    }

    for subview in volumeView.subviews {
      if let slider = subview as? UISlider {
        self.cachedVolumeSlider = slider
        return slider
      }
    }
    return nil
  }

  private func applySystemVolume(_ volume: Float) {
    guard let slider = ensureVolumeSliderReady() else { return }
    slider.setValue(volume, animated: false)
    slider.sendActions(for: .valueChanged)
  }

  private static func findRouteButton(in view: UIView) -> UIButton? {
    if let btn = view as? UIButton {
      return btn
    }
    for subview in view.subviews {
      if let found = findRouteButton(in: subview) {
        return found
      }
    }
    return nil
  }

  private static func triggerSystemRoutePicker() {
    guard let window = activeKeyWindow() else { return }
    let picker = AVRoutePickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
    picker.prioritizesVideoDevices = false
    picker.alpha = 0.01
    window.addSubview(picker)
    picker.layoutIfNeeded()
    if let btn = findRouteButton(in: picker) {
      btn.sendActions(for: .touchUpInside)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
      picker.removeFromSuperview()
    }
  }

  private static func readCurrentRouteDictionary() -> [String: String] {
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    guard let first = outputs.first else {
      return [
        "portName": "iPhone Speaker",
        "portType": "Speaker",
        "kind": "speaker"
      ]
    }

    let kind: String
    switch first.portType {
    case .bluetoothA2DP, .bluetoothLE, .bluetoothHFP:
      kind = "bluetooth"
    case .airPlay:
      kind = "airplay"
    case .headphones, .headsetMic, .usbAudio:
      kind = "headphones"
    case .carAudio:
      kind = "car"
    case .builtInSpeaker, .builtInReceiver:
      kind = "speaker"
    default:
      kind = "speaker"
    }

    let displayName: String
    if first.portType == .builtInSpeaker || first.portType == .builtInReceiver {
      displayName = "iPhone Speaker"
    } else {
      displayName = first.portName.isEmpty ? "Audio Device" : first.portName
    }

    return [
      "portName": displayName,
      "portType": first.portType.rawValue,
      "kind": kind
    ]
  }

  private static func configureNativeAudioSession(
    mixWithOthers: Bool,
    lastMix: inout Bool?,
    lastActive: inout Bool
  ) {
    // Always maintain unified `.playback` (options: []) within A7 Music so same-process
    // WKWebView + AVAudioPlayer + AVPlayer mix natively without toggling `.mixWithOthers`
    // or forcing CoreAudio hardware route resets on background exit / foreground return.
    let _ = mixWithOthers
    let session = AVAudioSession.sharedInstance()
    if lastActive && lastMix == false && session.category == .playback && session.categoryOptions == [] {
      return
    }
    do {
      if session.category != .playback || session.categoryOptions != [] {
        try session.setCategory(.playback, mode: .default, options: [])
      }
      try session.setActive(true)
      lastMix = false
      lastActive = true
    } catch {
      // Non-fatal fallback
    }
  }

  private func setupInterruptionObserver() {
    if let prev = interruptionObserver {
      NotificationCenter.default.removeObserver(prev)
    }
    if let prevReset = mediaResetObserver {
      NotificationCenter.default.removeObserver(prevReset)
    }
    if let prevLifeRoute = lifecycleRouteObserver {
      NotificationCenter.default.removeObserver(prevLifeRoute)
    }

    interruptionObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.interruptionNotification,
      object: AVAudioSession.sharedInstance(),
      queue: .main
    ) { [weak self] note in
      guard
        let self = self,
        let info = note.userInfo,
        let rawType = info[AVAudioSessionInterruptionTypeKey] as? UInt,
        let type = AVAudioSession.InterruptionType(rawValue: rawType)
      else { return }

      if type == .ended {
        let rawOpts = (info[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0
        let opts = AVAudioSession.InterruptionOptions(rawValue: rawOpts)
        if opts.contains(.shouldResume) {
          self.sessionLock.lock()
          let shouldResumeAnchor = self.anchorDesiredActive
          if shouldResumeAnchor {
            Self.configureNativeAudioSession(
              mixWithOthers: false,
              lastMix: &self.lastMixWithOthers,
              lastActive: &self.lastSessionActive
            )
            self.startSilentPcmAnchor()
          }
          self.sessionLock.unlock()
        }
      }
    }

    mediaResetObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.mediaServicesWereResetNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      guard let self = self else { return }
      self.sessionLock.lock()
      self.lastSessionActive = false
      self.lastMixWithOthers = nil
      self.silentAudioPlayer = nil
      self.prepareSilentPcmAnchorLocked()
      if self.anchorDesiredActive {
        Self.configureNativeAudioSession(
          mixWithOthers: false,
          lastMix: &self.lastMixWithOthers,
          lastActive: &self.lastSessionActive
        )
        self.startSilentPcmAnchor()
      }
      self.sessionLock.unlock()
    }

    lifecycleRouteObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification,
      object: AVAudioSession.sharedInstance(),
      queue: .main
    ) { [weak self] note in
      guard let self = self else { return }
      let rawReason = (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) ?? 0
      let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason)
      if reason == .newDeviceAvailable || reason == .categoryChange || reason == .wakeFromSleep {
        self.sessionLock.lock()
        if self.anchorDesiredActive {
          try? AVAudioSession.sharedInstance().setActive(true)
          self.startSilentPcmAnchor()
        }
        self.sessionLock.unlock()
      }
    }
  }

  private func prepareSilentPcmAnchorLocked() {
    guard silentAudioPlayer == nil else { return }
    let wavData = Self.makeSilentWavData(durationSeconds: 1, sampleRate: 8000)
    if let player = try? AVAudioPlayer(data: wavData, fileTypeHint: AVFileType.wav.rawValue) {
      player.numberOfLoops = -1
      player.volume = 0.005
      player.prepareToPlay()
      silentAudioPlayer = player
    }
  }

  private func startSilentPcmAnchor() {
    prepareSilentPcmAnchorLocked()
    if let existing = silentAudioPlayer, !existing.isPlaying {
      existing.play()
    }
  }

  private func stopSilentPcmAnchor() {
    // Pause rather than deallocating so re-arming during swipe transitions is <1ms and glitch-free
    if let existing = silentAudioPlayer, existing.isPlaying {
      existing.pause()
    }
  }

  /// Generates a tiny 1-second silent 8kHz mono PCM WAV buffer in memory (zero disk I/O, zero VideoManager hijack).
  private static func makeSilentWavData(durationSeconds: Int, sampleRate: UInt32) -> Data {
    let numSamples = Int(sampleRate) * max(1, durationSeconds)
    let dataSize = UInt32(numSamples * 2)
    var data = Data(capacity: 44 + Int(dataSize))
    func appendLE(_ val: UInt32) {
      var le = val.littleEndian
      data.append(Data(bytes: &le, count: 4))
    }
    func appendLE16(_ val: UInt16) {
      var le = val.littleEndian
      data.append(Data(bytes: &le, count: 2))
    }
    data.append("RIFF".data(using: .ascii)!)
    appendLE(36 + dataSize)
    data.append("WAVEfmt ".data(using: .ascii)!)
    appendLE(16)
    appendLE16(1)
    appendLE16(1)
    appendLE(sampleRate)
    appendLE(sampleRate * 2)
    appendLE16(2)
    appendLE16(16)
    data.append("data".data(using: .ascii)!)
    appendLE(dataSize)
    data.append(Data(count: Int(dataSize)))
    return data
  }
}

public final class A7RoutePickerView: ExpoView {
  private let routePicker = AVRoutePickerView()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    routePicker.prioritizesVideoDevices = false
    routePicker.backgroundColor = .clear
    routePicker.tintColor = .clear
    routePicker.activeTintColor = .clear
    routePicker.isUserInteractionEnabled = true
    routePicker.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(routePicker)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    routePicker.frame = bounds
    for subview in routePicker.subviews {
      if let button = subview as? UIButton {
        button.frame = bounds
        button.alpha = 0.02
      }
    }
  }

  func setPrioritizesVideoDevices(_ value: Bool) {
    routePicker.prioritizesVideoDevices = value
  }
}
