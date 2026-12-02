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
  private var hiddenVolumeView: MPVolumeView?
  private weak var cachedVolumeSlider: UISlider?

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
