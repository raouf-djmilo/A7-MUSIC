import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import ExpoModulesCore
import Foundation
import Intents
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

    AsyncFunction("consumeSharedUrl") { () -> String? in
      guard let defaults = UserDefaults(suiteName: "group.com.a7music.shared") else {
        return nil
      }
      guard let sharedUrl = defaults.string(forKey: "a7_shared_url"), !sharedUrl.isEmpty else {
        return nil
      }
      let ts = defaults.double(forKey: "a7_shared_timestamp")
      defaults.removeObject(forKey: "a7_shared_url")
      defaults.removeObject(forKey: "a7_shared_timestamp")
      defaults.synchronize()
      if ts > 0 && (Date().timeIntervalSince1970 - ts) > 120 {
        return nil
      }
      return sharedUrl
    }

    AsyncFunction("donateShareSuggestion") { (title: String?) -> Bool in
      let handle = INPersonHandle(value: "a7music.downloader", type: .unknown)
      let recipient = INPerson(
        personHandle: handle,
        nameComponents: nil,
        displayName: "A7 MUSIC",
        image: nil,
        contactIdentifier: nil,
        customIdentifier: "a7music.quick.download"
      )
      let spoken = (title?.isEmpty == false ? title! : "A7 MUSIC")
      let groupName = INSpeakableString(spokenPhrase: spoken)
      let intent = INSendMessageIntent(
        recipients: [recipient],
        outgoingMessageType: .outgoingMessageText,
        content: nil,
        speakableGroupName: groupName,
        conversationIdentifier: "a7music.share.downloader",
        serviceName: "A7 MUSIC",
        sender: nil,
        attachments: nil
      )
      let interaction = INInteraction(intent: intent, response: nil)
      interaction.direction = .outgoing
      interaction.donate(completion: nil)
      return true
    }

    // Hardware-accelerated Video Clip Trimmer & Aspect-Ratio Cropper (AVFoundation, max 60s)
    // Supports BOTH muxed MP4s AND adaptive separate video + audio streams (e.g. 720p H.264 + 128k AAC)
    AsyncFunction("exportTrimmedVideoClip") { (
      inputPath: String,
      startSec: Double,
      endSec: Double,
      targetAspect: Double,
      cropFit: String,
      outputPath: String,
      separateAudioPath: String?,
      promise: Promise
    ) in
      let cleanIn = inputPath.replacingOccurrences(of: "file://", with: "")
      let cleanOut = outputPath.replacingOccurrences(of: "file://", with: "")
      let inUrl = URL(fileURLWithPath: cleanIn)
      let outUrl = URL(fileURLWithPath: cleanOut)

      guard FileManager.default.fileExists(atPath: cleanIn) else {
        promise.reject("A7_CLIP_MISSING", "Input video file does not exist")
        return
      }

      let asset = AVURLAsset(url: inUrl)
      let totalDurationSec = CMTimeGetSeconds(asset.duration)
      guard totalDurationSec.isFinite && totalDurationSec > 0.5 else {
        promise.reject("A7_CLIP_DURATION", "Could not read video duration")
        return
      }

      let safeStart = max(0.0, min(startSec, max(0.0, totalDurationSec - 2.0)))
      let requestedLen = max(2.0, min(60.0, endSec - safeStart))
      let safeDuration = min(requestedLen, totalDurationSec - safeStart)
      let timeRange = CMTimeRange(
        start: CMTime(seconds: safeStart, preferredTimescale: 600),
        duration: CMTime(seconds: safeDuration, preferredTimescale: 600)
      )

      let composition = AVMutableComposition()
      guard
        let srcVideoTrack = asset.tracks(withMediaType: .video).first,
        let compVideoTrack = composition.addMutableTrack(
          withMediaType: .video,
          preferredTrackID: kCMPersistentTrackID_Invalid
        )
      else {
        promise.reject("A7_CLIP_TRACK", "Video track missing from input file")
        return
      }

      do {
        try compVideoTrack.insertTimeRange(timeRange, of: srcVideoTrack, at: .zero)
        // Prefer separate adaptive audio track if provided; otherwise use embedded audio track
        var chosenAudioTrack: AVAssetTrack? = nil
        if let rawSepAudio = separateAudioPath, !rawSepAudio.isEmpty {
          let cleanAud = rawSepAudio.replacingOccurrences(of: "file://", with: "")
          if FileManager.default.fileExists(atPath: cleanAud) {
            let audAsset = AVURLAsset(url: URL(fileURLWithPath: cleanAud))
            chosenAudioTrack = audAsset.tracks(withMediaType: .audio).first
          }
        }
        if chosenAudioTrack == nil {
          chosenAudioTrack = asset.tracks(withMediaType: .audio).first
        }
        if let srcAudioTrack = chosenAudioTrack,
           let compAudioTrack = composition.addMutableTrack(
             withMediaType: .audio,
             preferredTrackID: kCMPersistentTrackID_Invalid
           ) {
          let audDurSec = CMTimeGetSeconds(srcAudioTrack.timeRange.duration)
          let clampedAudDur = audDurSec.isFinite && audDurSec > safeStart
            ? min(safeDuration, audDurSec - safeStart)
            : safeDuration
          if clampedAudDur > 0.2 {
            let audRange = CMTimeRange(
              start: CMTime(seconds: safeStart, preferredTimescale: 600),
              duration: CMTime(seconds: clampedAudDur, preferredTimescale: 600)
            )
            try compAudioTrack.insertTimeRange(audRange, of: srcAudioTrack, at: .zero)
          }
        }
      } catch {
        promise.reject("A7_CLIP_INSERT", error.localizedDescription)
        return
      }

      let natSize = srcVideoTrack.naturalSize
      let prefTransform = srcVideoTrack.preferredTransform
      let transformedRect = CGRect(origin: .zero, size: natSize).applying(prefTransform)
      let orientedW = abs(transformedRect.width)
      let orientedH = abs(transformedRect.height)

      let safeAspect = max(0.45, min(2.0, targetAspect))
      let baseShort: CGFloat = 720.0
      var outW: CGFloat = safeAspect >= 1.0 ? baseShort * CGFloat(safeAspect) : baseShort
      var outH: CGFloat = safeAspect >= 1.0 ? baseShort : baseShort / CGFloat(safeAspect)
      let maxDim = max(outW, outH)
      if maxDim > 1080.0 {
        let down = 1080.0 / maxDim
        outW *= down
        outH *= down
      }
      let renderW = max(2, floor(outW / 2.0) * 2.0)
      let renderH = max(2, floor(outH / 2.0) * 2.0)
      let renderSize = CGSize(width: renderW, height: renderH)

      let scaleX = renderW / max(1, orientedW)
      let scaleY = renderH / max(1, orientedH)
      let scale = (cropFit == "fit") ? min(scaleX, scaleY) : max(scaleX, scaleY)

      let normalizeOrigin = CGAffineTransform(
        translationX: -transformedRect.origin.x,
        y: -transformedRect.origin.y
      )
      let scaledW = orientedW * scale
      let scaledH = orientedH * scale
      let centerTx = (renderW - scaledW) / 2.0
      let centerTy = (renderH - scaledH) / 2.0

      let finalTransform = prefTransform
        .concatenating(normalizeOrigin)
        .concatenating(CGAffineTransform(scaleX: scale, y: scale))
        .concatenating(CGAffineTransform(translationX: centerTx, y: centerTy))

      let layerInstruction = AVMutableVideoCompositionLayerInstruction(assetTrack: compVideoTrack)
      layerInstruction.setTransform(finalTransform, at: .zero)

      let instruction = AVMutableVideoCompositionInstruction()
      instruction.timeRange = CMTimeRange(start: .zero, duration: timeRange.duration)
      instruction.layerInstructions = [layerInstruction]

      let videoComposition = AVMutableVideoComposition()
      videoComposition.renderSize = renderSize
      videoComposition.frameDuration = CMTime(value: 1, timescale: 30)
      videoComposition.instructions = [instruction]

      try? FileManager.default.removeItem(at: outUrl)
      try? FileManager.default.createDirectory(
        at: outUrl.deletingLastPathComponent(),
        withIntermediateDirectories: true
      )

      guard let exporter = AVAssetExportSession(
        asset: composition,
        presetName: AVAssetExportPresetHighestQuality
      ) else {
        promise.reject("A7_CLIP_EXPORTER", "Unable to create AVAssetExportSession")
        return
      }

      exporter.outputURL = outUrl
      exporter.outputFileType = .mp4
      exporter.shouldOptimizeForNetworkUse = true
      exporter.videoComposition = videoComposition

      exporter.exportAsynchronously {
        if exporter.status == .completed {
          promise.resolve(Self.ensureFileUri(cleanOut))
        } else {
          promise.reject(
            "A7_CLIP_EXPORT_FAILED",
            exporter.error?.localizedDescription ?? "Video clip export failed"
          )
        }
      }
    }

    // Hardware-accelerated Cover Image + Trimmed Audio -> Shareable HD MP4 Video Clip (max 60s)
    AsyncFunction("exportCoverAudioClip") { (
      imagePath: String,
      audioPath: String,
      startSec: Double,
      endSec: Double,
      targetAspect: Double,
      outputPath: String,
      promise: Promise
    ) in
      self.downloadWorkerQueue.async {
        let cleanImg = imagePath.replacingOccurrences(of: "file://", with: "")
        let cleanAud = audioPath.replacingOccurrences(of: "file://", with: "")
        let cleanOut = outputPath.replacingOccurrences(of: "file://", with: "")

        guard let uiImage = UIImage(contentsOfFile: cleanImg), let cgImg = uiImage.cgImage else {
          promise.reject("A7_COVER_CLIP_IMG", "Cover image missing or unreadable")
          return
        }
        guard FileManager.default.fileExists(atPath: cleanAud) else {
          promise.reject("A7_COVER_CLIP_AUD", "Audio file missing")
          return
        }

        let audioAsset = AVURLAsset(url: URL(fileURLWithPath: cleanAud))
        let totalDur = CMTimeGetSeconds(audioAsset.duration)
        guard totalDur.isFinite && totalDur > 0.5 else {
          promise.reject("A7_COVER_CLIP_DUR", "Audio duration unreadable")
          return
        }

        let safeStart = max(0.0, min(startSec, max(0.0, totalDur - 2.0)))
        let safeDur = min(max(2.0, min(60.0, endSec - safeStart)), totalDur - safeStart)

        let safeAspect = max(0.45, min(2.0, targetAspect))
        let baseShort: CGFloat = 720.0
        var outW: CGFloat = safeAspect >= 1.0 ? baseShort * CGFloat(safeAspect) : baseShort
        var outH: CGFloat = safeAspect >= 1.0 ? baseShort : baseShort / CGFloat(safeAspect)
        let maxDim = max(outW, outH)
        if maxDim > 1080.0 {
          let down = 1080.0 / maxDim
          outW *= down
          outH *= down
        }
        let renderW = Int(max(2, floor(outW / 2.0) * 2.0))
        let renderH = Int(max(2, floor(outH / 2.0) * 2.0))

        let tempVidPath = cleanOut + ".vonly.mp4"
        let tempVidUrl = URL(fileURLWithPath: tempVidPath)
        let finalOutUrl = URL(fileURLWithPath: cleanOut)
        try? FileManager.default.removeItem(at: tempVidUrl)
        try? FileManager.default.removeItem(at: finalOutUrl)
        try? FileManager.default.createDirectory(
          at: finalOutUrl.deletingLastPathComponent(),
          withIntermediateDirectories: true
        )

        do {
          // 1. Write lightweight 1fps static H.264 video frame buffer matching audio clip duration
          let writer = try AVAssetWriter(outputURL: tempVidUrl, fileType: .mp4)
          let settings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: renderW,
            AVVideoHeightKey: renderH,
          ]
          let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
          input.expectsMediaDataInRealTime = false
          let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: input,
            sourcePixelBufferAttributes: [
              kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB,
              kCVPixelBufferWidthKey as String: renderW,
              kCVPixelBufferHeightKey as String: renderH,
            ]
          )
          writer.add(input)
          writer.startWriting()
          writer.startSession(atSourceTime: .zero)

          var pixelBufferOpt: CVPixelBuffer?
          let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            renderW,
            renderH,
            kCVPixelFormatType_32ARGB,
            [
              kCVPixelBufferCGImageCompatibilityKey as String: true,
              kCVPixelBufferCGBitmapContextCompatibilityKey as String: true,
            ] as CFDictionary,
            &pixelBufferOpt
          )
          guard status == kCVReturnSuccess, let pixelBuffer = pixelBufferOpt else {
            throw NSError(domain: "A7CoverClip", code: -1, userInfo: [NSLocalizedDescriptionKey: "PixelBuffer allocation failed"])
          }

          CVPixelBufferLockBaseAddress(pixelBuffer, [])
          if let ctx = CGContext(
            data: CVPixelBufferGetBaseAddress(pixelBuffer),
            width: renderW,
            height: renderH,
            bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer),
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue
          ) {
            ctx.setFillColor(UIColor(red: 0.06, green: 0.07, blue: 0.09, alpha: 1.0).cgColor)
            ctx.fill(CGRect(x: 0, y: 0, width: renderW, height: renderH))

            // Aspect-fill cover card cleanly into renderW x renderH
            let imgW = CGFloat(cgImg.width)
            let imgH = CGFloat(cgImg.height)
            let fillScale = min(CGFloat(renderW) / max(1, imgW), CGFloat(renderH) / max(1, imgH))
            let drawW = imgW * fillScale
            let drawH = imgH * fillScale
            let drawRect = CGRect(
              x: (CGFloat(renderW) - drawW) / 2.0,
              y: (CGFloat(renderH) - drawH) / 2.0,
              width: drawW,
              height: drawH
            )
            ctx.interpolationQuality = .high
            ctx.draw(cgImg, in: drawRect)
          }
          CVPixelBufferUnlockBaseAddress(pixelBuffer, [])

          let frameTimes: [Double] = [0.0, max(0.5, safeDur - 0.1)]
          for sec in frameTimes {
            while !input.isReadyForMoreMediaData {
              Thread.sleep(forTimeInterval: 0.01)
            }
            adaptor.append(pixelBuffer, withPresentationTime: CMTime(seconds: sec, preferredTimescale: 600))
          }
          input.markAsFinished()

          let sem = DispatchSemaphore(value: 0)
          writer.finishWriting { sem.signal() }
          sem.wait()

          guard writer.status == .completed else {
            throw writer.error ?? NSError(domain: "A7CoverClip", code: -2, userInfo: [NSLocalizedDescriptionKey: "Static video write failed"])
          }

          // 2. Passthrough-mux the static H.264 video + trimmed AAC audio slice into final MP4
          let vidAsset = AVURLAsset(url: tempVidUrl)
          let comp = AVMutableComposition()
          guard
            let vTrack = vidAsset.tracks(withMediaType: .video).first,
            let aTrack = audioAsset.tracks(withMediaType: .audio).first,
            let cVid = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
            let cAud = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
          else {
            throw NSError(domain: "A7CoverClip", code: -3, userInfo: [NSLocalizedDescriptionKey: "Missing tracks for cover clip mux"])
          }

          let audRange = CMTimeRange(
            start: CMTime(seconds: safeStart, preferredTimescale: 600),
            duration: CMTime(seconds: safeDur, preferredTimescale: 600)
          )
          let vidDur = CMTimeMinimum(vidAsset.duration, audRange.duration)
          try cVid.insertTimeRange(CMTimeRange(start: .zero, duration: vidDur), of: vTrack, at: .zero)
          try cAud.insertTimeRange(audRange, of: aTrack, at: .zero)

          guard let exporter = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetPassthrough) else {
            throw NSError(domain: "A7CoverClip", code: -4, userInfo: [NSLocalizedDescriptionKey: "Exporter init failed"])
          }
          exporter.outputURL = finalOutUrl
          exporter.outputFileType = .mp4
          exporter.shouldOptimizeForNetworkUse = true
          exporter.exportAsynchronously {
            try? FileManager.default.removeItem(at: tempVidUrl)
            if exporter.status == .completed {
              promise.resolve(Self.ensureFileUri(cleanOut))
            } else {
              promise.reject("A7_COVER_CLIP_FAIL", exporter.error?.localizedDescription ?? "Cover audio clip export failed")
            }
          }
        } catch {
          try? FileManager.default.removeItem(at: tempVidUrl)
          promise.reject("A7_COVER_CLIP_ERR", error.localizedDescription)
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
