import AVFoundation
import CoreMedia
import ExpoModulesCore
import Foundation
import UIKit

/// True iOS Background URLSession download coordinator so large video downloads survive
/// screen lock & app suspension beyond the ~30s UIBackgroundTask window.
private final class BackgroundDownloadCoordinator: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
  private struct Job {
    let taskId: String
    let destUrl: URL
    let promise: Promise
  }

  private let lock = NSLock()
  private var jobsBySessionTaskId: [Int: Job] = [:]
  private weak var module: A7MediaEngineModule?
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.background(
      withIdentifier: "com.a77jmilo.a7music.bgdownload.v1"
    )
    config.isDiscretionary = false
    config.sessionSendsLaunchEvents = true
    config.waitsForConnectivity = true
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  init(module: A7MediaEngineModule) {
    self.module = module
    super.init()
  }

  func enqueue(taskId: String, url: URL, headers: [String: String], destUrl: URL, promise: Promise) {
    var req = URLRequest(url: url)
    for (k, v) in headers {
      req.setValue(v, forHTTPHeaderField: k)
    }
    let task = session.downloadTask(with: req)
    lock.lock()
    jobsBySessionTaskId[task.taskIdentifier] = Job(taskId: taskId, destUrl: destUrl, promise: promise)
    lock.unlock()
    task.resume()
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64,
    totalBytesExpectedToWrite: Int64
  ) {
    lock.lock()
    let job = jobsBySessionTaskId[downloadTask.taskIdentifier]
    lock.unlock()
    guard let job else { return }

    let ratio: Double = totalBytesExpectedToWrite > 0
      ? min(0.99, max(0.02, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite)))
      : 0.15

    let payload: [String: Any] = [
      "videoId": job.taskId,
      "status": "downloading",
      "progress": ratio,
      "writtenBytes": Double(totalBytesWritten),
      "totalBytes": Double(max(0, totalBytesExpectedToWrite)),
      "mode": "video"
    ]
    DispatchQueue.main.async { [weak module = self.module] in
      module?.emitProgressPayload(payload)
    }
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {
    lock.lock()
    let job = jobsBySessionTaskId.removeValue(forKey: downloadTask.taskIdentifier)
    lock.unlock()
    guard let job else { return }

    do {
      let fm = FileManager.default
      let parent = job.destUrl.deletingLastPathComponent()
      if !fm.fileExists(atPath: parent.path) {
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
      }
      if fm.fileExists(atPath: job.destUrl.path) {
        try fm.removeItem(at: job.destUrl)
      }
      try fm.moveItem(at: location, to: job.destUrl)
      job.promise.resolve("file://\(job.destUrl.path)")
    } catch {
      job.promise.reject("A7_BG_SAVE_ERROR", error.localizedDescription)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error else { return }
    lock.lock()
    let job = jobsBySessionTaskId.removeValue(forKey: task.taskIdentifier)
    lock.unlock()
    job?.promise.reject("A7_BG_DOWNLOAD_ERROR", error.localizedDescription)
  }
}

private final class BackgroundTaskGuard: @unchecked Sendable {
  private let lock = NSLock()
  private var taskId: UIBackgroundTaskIdentifier = .invalid

  init(name: String) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      let id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
        self?.end()
      }
      self.lock.lock()
      if self.taskId == .invalid {
        self.taskId = id
      } else if id != .invalid {
        UIApplication.shared.endBackgroundTask(id)
      }
      self.lock.unlock()
    }
  }

  func end() {
    lock.lock()
    let id = taskId
    taskId = .invalid
    lock.unlock()
    if id != .invalid {
      DispatchQueue.main.async {
        UIApplication.shared.endBackgroundTask(id)
      }
    }
  }
}

private final class SwiftDownloadEventSink: DownloadEventSink, @unchecked Sendable {
  private weak var module: A7MediaEngineModule?

  init(module: A7MediaEngineModule) {
    self.module = module
  }

  func onProgress(event: DownloadProgressEvent) {
    let payload: [String: Any] = [
      "videoId": event.videoId,
      "status": event.status,
      "progress": event.progress,
      "writtenBytes": Double(event.writtenBytes),
      "totalBytes": Double(event.totalBytes),
      "mode": event.mode,
      "errorMessage": event.errorMessage as Any
    ]
    DispatchQueue.main.async { [weak module = self.module] in
      module?.emitProgressPayload(payload)
    }
  }
}

public final class A7MediaEngineModule: Module {
  static let progressEvent = "onRustDownloadProgress"

  private let engineLock = NSLock()
  private var rustEngine: A7MediaEngine?
  private var thermalObserver: NSObjectProtocol?
  private var powerObserver: NSObjectProtocol?
  private var bgObserver: NSObjectProtocol?
  private var fgObserver: NSObjectProtocol?
  private var isInBackground = false
  private lazy var bgDownloadCoordinator = BackgroundDownloadCoordinator(module: self)

  private let downloadWorkerQueue = DispatchQueue(
    label: "com.a7music.rust.download",
    qos: .userInitiated,
    attributes: .concurrent
  )
  private let analysisWorkerQueue = DispatchQueue(
    label: "com.a7music.rust.analysis",
    qos: .utility,
    attributes: .concurrent
  )

  public func definition() -> ModuleDefinition {
    Name("A7MediaEngine")

    Events(A7MediaEngineModule.progressEvent)

    OnCreate {
      self.setupSystemObservers()
      _ = try? self.ensureEngine()
    }

    OnDestroy {
      if let o = self.thermalObserver { NotificationCenter.default.removeObserver(o) }
      if let o = self.powerObserver { NotificationCenter.default.removeObserver(o) }
      if let o = self.bgObserver { NotificationCenter.default.removeObserver(o) }
      if let o = self.fgObserver { NotificationCenter.default.removeObserver(o) }
      self.thermalObserver = nil
      self.powerObserver = nil
      self.bgObserver = nil
      self.fgObserver = nil
    }

    AsyncFunction("getEngineVersion") { () -> String in
      let engine = try self.ensureEngine()
      return engine.engineVersion()
    }

    AsyncFunction("getProxyPort") { () -> Int in
      let engine = try self.ensureEngine()
      return Int(engine.proxyPort())
    }

    AsyncFunction("registerProxyStream") { (payload: [String: Any]) -> String in
      let engine = try self.ensureEngine()
      let streamId = (payload["streamId"] as? String) ?? ""
      let upstreamUrl = (payload["upstreamUrl"] as? String) ?? ""
      let headers = (payload["headers"] as? [String: String]) ?? [:]
      let mimeType = (payload["mimeType"] as? String) ?? "audio/mp4"
      let hintNum = payload["contentLengthHint"] as? NSNumber
      let reg = ProxyStreamRegistration(
        streamId: streamId,
        upstreamUrl: upstreamUrl,
        headers: headers,
        mimeType: mimeType,
        contentLengthHint: hintNum?.uint64Value
      )
      return try engine.registerProxyStream(registration: reg)
    }

    AsyncFunction("prefetchProxyStream") { (streamId: String) in
      let engine = try self.ensureEngine()
      engine.prefetchProxyStream(streamId: streamId)
    }

    AsyncFunction("unregisterProxyStream") { (streamId: String) in
      let engine = try self.ensureEngine()
      engine.unregisterProxyStream(streamId: streamId)
    }

    AsyncFunction("startDownload") { (payload: [String: Any], promise: Promise) in
      self.downloadWorkerQueue.async {
        let bgGuard = BackgroundTaskGuard(name: "A7RustDownload")
        defer { bgGuard.end() }

        do {
          let engine = try self.ensureEngine()
          let req = Self.parseDownloadRequest(payload)
          let sink = SwiftDownloadEventSink(module: self)
          let track = try engine.startDownload(request: req, sink: sink)
          promise.resolve(Self.storedTrackToDict(track))
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("resumePausedDownload") { (videoId: String, promise: Promise) in
      self.downloadWorkerQueue.async {
        let bgGuard = BackgroundTaskGuard(name: "A7RustResumeDownload")
        defer { bgGuard.end() }

        do {
          let engine = try self.ensureEngine()
          let sink = SwiftDownloadEventSink(module: self)
          if let track = try engine.resumePausedDownload(videoId: videoId, sink: sink) {
            promise.resolve(Self.storedTrackToDict(track))
          } else {
            promise.resolve(nil)
          }
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("pauseDownload") { (videoId: String) -> Bool in
      let engine = try self.ensureEngine()
      return engine.pauseDownload(videoId: videoId)
    }

    AsyncFunction("cancelDownload") { (videoId: String) -> Bool in
      let engine = try self.ensureEngine()
      return engine.cancelDownload(videoId: videoId)
    }

    AsyncFunction("getLocalTrack") { (videoId: String) -> [String: Any]? in
      let engine = try self.ensureEngine()
      guard let track = try engine.getLocalTrack(videoId: videoId) else {
        return nil
      }
      return Self.storedTrackToDict(track)
    }

    AsyncFunction("listDownloadedTracks") { () -> [[String: Any]] in
      let engine = try self.ensureEngine()
      let tracks = try engine.listDownloadedTracks()
      return tracks.map(Self.storedTrackToDict)
    }

    AsyncFunction("searchDownloadedTracks") { (query: String, limit: Int?) -> [[String: Any]] in
      let engine = try self.ensureEngine()
      let safeLimit = UInt32(max(1, min(limit ?? 100, 1000)))
      let tracks = try engine.searchDownloadedTracks(query: query, limit: safeLimit)
      return tracks.map(Self.storedTrackToDict)
    }

    AsyncFunction("deleteDownloadedTrackMode") { (videoId: String, removeMode: String) -> Bool in
      let engine = try self.ensureEngine()
      return try engine.deleteDownloadedTrackMode(videoId: videoId, removeMode: removeMode)
    }

    AsyncFunction("deleteDownloadedTracksBatch") { (videoIds: [String]) -> Int in
      let engine = try self.ensureEngine()
      let count = try engine.deleteDownloadedTracksBatch(videoIds: videoIds)
      return Int(count)
    }

    AsyncFunction("clearAllDownloads") { () -> Bool in
      let engine = try self.ensureEngine()
      try engine.clearAllDownloads()
      return true
    }

    AsyncFunction("getStorageUsage") { () -> [String: Any] in
      let engine = try self.ensureEngine()
      let usage = try engine.getStorageUsage()
      return [
        "totalBytes": Double(usage.totalBytes),
        "trackCount": Int(usage.trackCount)
      ]
    }

    AsyncFunction("migrateLegacyManifest") { (manifestJson: String) -> Int in
      let engine = try self.ensureEngine()
      let imported = try engine.migrateLegacyManifest(manifestJson: manifestJson)
      return Int(imported)
    }

    AsyncFunction("pruneMissingFiles") { (promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let changed = try engine.pruneMissingFiles()
          promise.resolve(Int(changed))
        } catch {
          promise.reject(error)
        }
      }
    }

    AsyncFunction("backfillTrackAnalysis") { (videoId: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          if let updated = try engine.backfillTrackAnalysis(videoId: videoId) {
            promise.resolve(Self.storedTrackToDict(updated))
          } else {
            promise.resolve(nil)
          }
        } catch {
          promise.reject(error)
        }
      }
    }

    AsyncFunction("inspectAudioFile") { (filePath: String) -> [String: Any] in
      let engine = try self.ensureEngine()
      let info = try engine.inspectAudioFile(filePath: filePath)
      return Self.inspectionToDict(info)
    }

    AsyncFunction("analyzeAudioFile") { (filePath: String, waveformBins: Int?, skipHeavyDecode: Bool?, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let bins = UInt32(max(16, min(waveformBins ?? 96, 256)))
          let analysis = try engine.analyzeAudioFile(
            filePath: filePath,
            waveformBins: bins,
            skipHeavyDecode: skipHeavyDecode ?? false
          )
          promise.resolve([
            "inspection": Self.inspectionToDict(analysis.inspection),
            "waveformPeaks": analysis.waveformPeaks.map { Int($0) },
            "integratedLufs": analysis.integratedLufs,
            "replayGainDb": analysis.replayGainDb,
            "peakLinear": analysis.peakLinear
          ])
        } catch {
          promise.reject(error)
        }
      }
    }

    AsyncFunction("extractCoverPalette") { (imagePath: String) -> [String: Any] in
      let engine = try self.ensureEngine()
      let palette = try engine.extractCoverPalette(imagePath: imagePath)
      return Self.paletteToDict(palette)
    }

    AsyncFunction("extractCoverPaletteSmart") { (source: String, cacheKey: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let palette = try engine.extractCoverPaletteSmart(source: source, cacheKey: cacheKey)
          promise.resolve(Self.paletteToDict(palette))
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("resolveSmartCover") {
      (videoId: String?, thumbnailUrl: String, title: String, artist: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let resolved = try engine.resolveSmartCover(
            videoId: videoId,
            thumbnailUrl: thumbnailUrl,
            title: title,
            artist: artist
          )
          var out: [String: Any] = [
            "cacheKey": resolved.cacheKey,
            "resolvedUrl": resolved.resolvedUrl,
            "sourceKind": resolved.sourceKind,
            "width": Int(resolved.width),
            "height": Int(resolved.height)
          ]
          if let pal = resolved.palette {
            out["palette"] = Self.paletteToDict(pal)
          }
          promise.resolve(out)
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("getHomeCache") { (compositeKey: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          if let entry = try engine.getHomeCache(compositeKey: compositeKey) {
            promise.resolve([
              "compositeKey": entry.compositeKey,
              "scopeKey": entry.scopeKey,
              "kind": entry.kind,
              "payloadJson": entry.payloadJson,
              "generatedAtMs": Double(entry.generatedAtMs)
            ])
          } else {
            promise.resolve(nil)
          }
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("saveHomeCache") {
      (
        compositeKey: String,
        scopeKey: String,
        kind: String,
        payloadJson: String,
        generatedAtMs: Double,
        promise: Promise
      ) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          try engine.saveHomeCache(
            compositeKey: compositeKey,
            scopeKey: scopeKey,
            kind: kind,
            payloadJson: payloadJson,
            generatedAtMs: Int64(generatedAtMs)
          )
          promise.resolve(true)
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("clearHomeCacheScope") { (scopeKey: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let deleted = try engine.clearHomeCacheScope(scopeKey: scopeKey)
          promise.resolve(Int(deleted))
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("getTasteGraph") { (scopeKey: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let graph = try engine.getTasteGraphJson(scopeKey: scopeKey)
          promise.resolve(graph)
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("saveTasteGraph") {
      (scopeKey: String, graphJson: String, updatedAtMs: Double, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          try engine.saveTasteGraphJson(
            scopeKey: scopeKey,
            graphJson: graphJson,
            updatedAtMs: Int64(updatedAtMs)
          )
          promise.resolve(true)
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("scoreQuickPicksJson") { (requestJson: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let result = try engine.scoreQuickPicksJson(requestJson: requestJson)
          promise.resolve(result)
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("rankHomeTracksJson") { (requestJson: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let result = try engine.rankHomeTracksJson(requestJson: requestJson)
          promise.resolve(result)
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("fetchHomeBundleJson") { (requestJson: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let result = try engine.fetchHomeBundleJson(requestJson: requestJson)
          promise.resolve(result)
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("prewarmHomeCovers") { (itemsJson: String, promise: Promise) in
      self.analysisWorkerQueue.async {
        do {
          let engine = try self.ensureEngine()
          let count = try engine.prewarmHomeCovers(itemsJson: itemsJson)
          promise.resolve(Int(count))
        } catch {
          Self.rejectRustError(promise, error)
        }
      }
    }

    AsyncFunction("downloadFileInBackground") {
      (taskId: String, urlStr: String, headers: [String: String], destPath: String, promise: Promise) in
      guard let url = URL(string: urlStr) else {
        promise.reject("A7_BG_INVALID_URL", "Invalid download URL")
        return
      }
      let cleanDest = destPath.hasPrefix("file://") ? String(destPath.dropFirst(7)) : destPath
      let destUrl = URL(fileURLWithPath: cleanDest)
      self.bgDownloadCoordinator.enqueue(
        taskId: taskId,
        url: url,
        headers: headers,
        destUrl: destUrl,
        promise: promise
      )
    }

    AsyncFunction("muxPassthroughMp4") {
      (videoPath: String, audioPath: String, outputPath: String, promise: Promise) in
      self.downloadWorkerQueue.async {
        let cleanVideo = videoPath.hasPrefix("file://") ? String(videoPath.dropFirst(7)) : videoPath
        let cleanAudio = audioPath.hasPrefix("file://") ? String(audioPath.dropFirst(7)) : audioPath
        let cleanOut = outputPath.hasPrefix("file://") ? String(outputPath.dropFirst(7)) : outputPath

        let videoAsset = AVURLAsset(url: URL(fileURLWithPath: cleanVideo))
        let audioAsset = AVURLAsset(url: URL(fileURLWithPath: cleanAudio))
        let composition = AVMutableComposition()

        guard
          let videoTrack = videoAsset.tracks(withMediaType: .video).first,
          let audioTrack = audioAsset.tracks(withMediaType: .audio).first,
          let compVideo = composition.addMutableTrack(
            withMediaType: .video,
            preferredTrackID: kCMPersistentTrackID_Invalid
          ),
          let compAudio = composition.addMutableTrack(
            withMediaType: .audio,
            preferredTrackID: kCMPersistentTrackID_Invalid
          )
        else {
          promise.reject("A7_MUX_TRACK_ERROR", "Missing video or audio track for passthrough muxing")
          return
        }

        do {
          let duration = CMTimeMinimum(videoAsset.duration, audioAsset.duration)
          let range = CMTimeRange(start: .zero, duration: duration)
          try compVideo.insertTimeRange(range, of: videoTrack, at: .zero)
          compVideo.preferredTransform = videoTrack.preferredTransform
          try compAudio.insertTimeRange(range, of: audioTrack, at: .zero)

          let outUrl = URL(fileURLWithPath: cleanOut)
          if FileManager.default.fileExists(atPath: cleanOut) {
            try FileManager.default.removeItem(at: outUrl)
          }

          guard let exporter = AVAssetExportSession(
            asset: composition,
            presetName: AVAssetExportPresetPassthrough
          ) else {
            promise.reject("A7_MUX_INIT_ERROR", "Could not create passthrough export session")
            return
          }

          exporter.outputURL = outUrl
          exporter.outputFileType = .mp4
          exporter.shouldOptimizeForNetworkUse = true
          exporter.exportAsynchronously {
            switch exporter.status {
            case .completed:
              promise.resolve("file://\(cleanOut)")
            default:
              promise.reject(
                "A7_MUX_EXPORT_ERROR",
                exporter.error?.localizedDescription ?? "Passthrough mux export failed"
              )
            }
          }
        } catch {
          promise.reject("A7_MUX_ERROR", error.localizedDescription)
        }
      }
    }
  }

  private static func paletteToDict(_ palette: CoverPalette) -> [String: Any] {
    return [
      "primaryHex": palette.primaryHex,
      "secondaryHex": palette.secondaryHex,
      "accentHex": palette.accentHex,
      "topLeftHex": palette.topLeftHex,
      "topRightHex": palette.topRightHex,
      "bottomLeftHex": palette.bottomLeftHex,
      "bottomRightHex": palette.bottomRightHex,
      "isDark": palette.isDark
    ]
  }

  private static func rejectRustError(_ promise: Promise, _ error: Error) {
    let raw = String(describing: error)
    if raw.localizedCaseInsensitiveContains("Paused") {
      promise.reject("A7_MEDIA_PAUSED", "Download paused by user")
      return
    }
    if raw.localizedCaseInsensitiveContains("Cancelled") {
      promise.reject("A7_MEDIA_CANCELLED", "Download cancelled by user")
      return
    }
    promise.reject("A7_MEDIA_ERROR", raw)
  }

  func emitProgressPayload(_ payload: [String: Any]) {
    sendEvent(A7MediaEngineModule.progressEvent, payload)
  }

  private func ensureEngine() throws -> A7MediaEngine {
    engineLock.lock()
    defer { engineLock.unlock() }
    if let existing = rustEngine {
      return existing
    }
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let baseDir = docs.appendingPathComponent("a7flow_download_music", isDirectory: true).path
    let created = try A7MediaEngine(baseDir: baseDir)
    rustEngine = created
    pushResourceStateLocked(created)
    return created
  }

  private func setupSystemObservers() {
    let nc = NotificationCenter.default
    thermalObserver = nc.addObserver(
      forName: ProcessInfo.thermalStateDidChangeNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.syncResourceState()
    }
    powerObserver = nc.addObserver(
      forName: NSNotification.Name.NSProcessInfoPowerStateDidChange,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.syncResourceState()
    }
    bgObserver = nc.addObserver(
      forName: UIApplication.didEnterBackgroundNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.isInBackground = true
      self?.syncResourceState()
    }
    fgObserver = nc.addObserver(
      forName: UIApplication.willEnterForegroundNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.isInBackground = false
      self?.syncResourceState()
    }
  }

  private func syncResourceState() {
    engineLock.lock()
    defer { engineLock.unlock() }
    if let engine = rustEngine {
      pushResourceStateLocked(engine)
    }
  }

  private func pushResourceStateLocked(_ engine: A7MediaEngine) {
    let p = ProcessInfo.processInfo
    let thermal: UInt8
    switch p.thermalState {
    case .nominal: thermal = 0
    case .fair: thermal = 1
    case .serious: thermal = 2
    case .critical: thermal = 3
    @unknown default: thermal = 0
    }
    engine.updateResourceState(state: EngineResourceState(
      lowPowerMode: p.isLowPowerModeEnabled,
      thermalLevel: thermal,
      inBackground: isInBackground
    ))
  }

  private static func parseCandidates(_ raw: Any?) -> [StreamCandidate] {
    guard let list = raw as? [[String: Any]] else { return [] }
    return list.compactMap { item in
      guard let url = item["url"] as? String, !url.isEmpty else { return nil }
      return StreamCandidate(
        url: url,
        kind: (item["kind"] as? String) ?? "direct",
        ext: (item["ext"] as? String) ?? "m4a",
        qualityLabel: item["qualityLabel"] as? String,
        headers: (item["headers"] as? [String: String]) ?? [:]
      )
    }
  }

  private static func parseDownloadRequest(_ payload: [String: Any]) -> DownloadRequest {
    let durHint = (payload["durationHintMs"] as? NSNumber)?.uint64Value ?? 180_000
    return DownloadRequest(
      videoId: (payload["videoId"] as? String) ?? "",
      title: (payload["title"] as? String) ?? "Track",
      artist: (payload["artist"] as? String) ?? "Artist",
      album: payload["album"] as? String,
      thumbnailUrl: (payload["thumbnailUrl"] as? String) ?? "",
      artworkUrl: payload["artworkUrl"] as? String,
      existingArtworkPath: payload["existingArtworkPath"] as? String,
      mode: (payload["mode"] as? String) ?? "audio",
      quality: (payload["quality"] as? String) ?? "auto",
      durationHintMs: durHint,
      bitrateLabelHint: payload["bitrateLabelHint"] as? String,
      videoQualityLabelHint: payload["videoQualityLabelHint"] as? String,
      audioCandidates: parseCandidates(payload["audioCandidates"]),
      videoCandidates: parseCandidates(payload["videoCandidates"])
    )
  }

  private static func ensureFileUri(_ path: String) -> String {
    guard !path.isEmpty else { return "" }
    if path.hasPrefix("file://") { return path }
    return "file://\(path)"
  }

  private static func storedTrackToDict(_ t: StoredTrack) -> [String: Any] {
    var dict: [String: Any] = [
      "videoId": t.videoId,
      "title": t.title,
      "artist": t.artist,
      "thumbnailUrl": t.thumbnailUrl,
      "artworkLocalPath": ensureFileUri(t.artworkLocalPath),
      "audioLocalPath": ensureFileUri(t.audioLocalPath),
      "mediaType": t.mediaType,
      "durationMs": Double(t.durationMs),
      "quality": t.quality,
      "bitrateLabel": t.bitrateLabel,
      "audioSizeBytes": Double(t.audioSizeBytes),
      "videoSizeBytes": Double(t.videoSizeBytes),
      "fileSizeBytes": Double(t.fileSizeBytes),
      "downloadedAtMs": Double(t.downloadedAtMs),
      "codec": t.codec,
      "sampleRate": Int(t.sampleRate),
      "waveformPeaks": t.waveformPeaks.map { Int($0) },
      "integratedLufs": t.integratedLufs,
      "replayGainDb": t.replayGainDb,
      "peakLinear": t.peakLinear
    ]
    if let album = t.album { dict["album"] = album }
    if let vidPath = t.videoLocalPath, !vidPath.isEmpty {
      dict["videoLocalPath"] = ensureFileUri(vidPath)
    }
    if let vq = t.videoQualityLabel {
      dict["videoQualityLabel"] = vq
    }
    return dict
  }

  private static func inspectionToDict(_ info: AudioInspection) -> [String: Any] {
    return [
      "isValid": info.isValid,
      "format": info.format,
      "codec": info.codec,
      "durationMs": Double(info.durationMs),
      "sampleRate": Int(info.sampleRate),
      "channels": Int(info.channels),
      "bitrateKbps": Int(info.bitrateKbps),
      "fileSizeBytes": Double(info.fileSizeBytes)
    ]
  }
}
