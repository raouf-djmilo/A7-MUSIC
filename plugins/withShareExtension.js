const fs = require('fs');
const path = require('path');
const {
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
  withDangerousMod,
} = require('@expo/config-plugins');

const EXTENSION_NAME = 'A7ShareExtension';
const APP_GROUP_ID = 'group.com.a7music.shared';
const URL_SCHEME = 'a7music';

const SHARE_VIEW_CONTROLLER_SWIFT = `import Foundation
import Intents
import UIKit
import UniformTypeIdentifiers

/// Headless zero-friction iOS Share Extension for A7 MUSIC.
/// Captures shared URLs or text from any app (Instagram, Facebook, Snapchat, TikTok,
/// YouTube, Spotify, Apple Music, X, Pinterest, Safari), persists to the shared App Group,
/// donates an INSendMessageIntent so iOS promotes A7 MUSIC into the top Siri Share Suggestions row,
/// and opens a7music://share?url=... immediately (<200ms).
@objc(ShareViewController)
final class ShareViewController: UIViewController {
  private let appGroupId = "${APP_GROUP_ID}"
  private let urlScheme = "${URL_SCHEME}"
  private var didProcess = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear
    view.isOpaque = false
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !didProcess else { return }
    didProcess = true
    extractSharedUrlAndOpenHost()
  }

  private func extractSharedUrlAndOpenHost() {
    guard let items = extensionContext?.inputItems as? [NSExtensionItem] else {
      completeExtension()
      return
    }

    var providers: [NSItemProvider] = []
    for item in items {
      if let attachments = item.attachments {
        providers.append(contentsOf: attachments)
      }
    }

    guard !providers.isEmpty else {
      completeExtension()
      return
    }

    resolveFirstUrl(from: providers, index: 0) { [weak self] foundUrl in
      guard let self = self else { return }
      DispatchQueue.main.async {
        if let rawUrl = foundUrl, !rawUrl.isEmpty {
          self.handoffToHostApp(sharedUrl: rawUrl)
        } else {
          self.completeExtension()
        }
      }
    }
  }

  private func resolveFirstUrl(
    from providers: [NSItemProvider],
    index: Int,
    completion: @escaping (String?) -> Void
  ) {
    if index >= providers.count {
      completion(nil)
      return
    }

    let provider = providers[index]
    let urlTypeId = UTType.url.identifier
    let textTypeId = UTType.plainText.identifier

    if provider.hasItemConformingToTypeIdentifier(urlTypeId) {
      provider.loadItem(forTypeIdentifier: urlTypeId, options: nil) { [weak self] item, _ in
        if let url = item as? URL {
          completion(url.absoluteString)
          return
        }
        if let str = item as? String, let extracted = self?.extractHttpUrl(from: str) {
          completion(extracted)
          return
        }
        if let data = item as? Data, let str = String(data: data, encoding: .utf8),
           let extracted = self?.extractHttpUrl(from: str) {
          completion(extracted)
          return
        }
        self?.resolveFirstUrl(from: providers, index: index + 1, completion: completion)
      }
      return
    }

    if provider.hasItemConformingToTypeIdentifier(textTypeId) {
      provider.loadItem(forTypeIdentifier: textTypeId, options: nil) { [weak self] item, _ in
        if let str = item as? String, let extracted = self?.extractHttpUrl(from: str) {
          completion(extracted)
          return
        }
        if let url = item as? URL {
          completion(url.absoluteString)
          return
        }
        self?.resolveFirstUrl(from: providers, index: index + 1, completion: completion)
      }
      return
    }

    resolveFirstUrl(from: providers, index: index + 1, completion: completion)
  }

  private func extractHttpUrl(from text: String) -> String? {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return nil }

    if let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) {
      let range = NSRange(trimmed.startIndex..<trimmed.endIndex, in: trimmed)
      if let match = detector.firstMatch(in: trimmed, options: [], range: range),
         let url = match.url {
        return url.absoluteString
      }
    }

    if trimmed.hasPrefix("http://") || trimmed.hasPrefix("https://") || trimmed.hasPrefix("spotify:") {
      return trimmed
    }
    return nil
  }

  private func handoffToHostApp(sharedUrl: String) {
    // 1. Persist in shared App Group (when App Group entitlement is active)
    if let sharedDefaults = UserDefaults(suiteName: appGroupId) {
      sharedDefaults.set(sharedUrl, forKey: "a7_shared_url")
      sharedDefaults.set(Date().timeIntervalSince1970, forKey: "a7_shared_timestamp")
      sharedDefaults.synchronize()
    }

    // 2. Donate INSendMessageIntent to lift A7 MUSIC to the top Siri Share Suggestions row
    donateShareSuggestion()

    // 3. Open host app immediately via deep link (works both with App Groups and unsigned sideloaded IPAs)
    var components = URLComponents()
    components.scheme = urlScheme
    components.host = "share"
    components.queryItems = [
      URLQueryItem(name: "url", value: sharedUrl),
      URLQueryItem(name: "ts", value: String(Int(Date().timeIntervalSince1970)))
    ]

    guard let deepLink = components.url else {
      completeExtension()
      return
    }

    openHostUrlViaResponderChain(deepLink)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) { [weak self] in
      self?.completeExtension()
    }
  }

  private func donateShareSuggestion() {
    let handle = INPersonHandle(value: "a7music.downloader", type: .unknown)
    let recipient = INPerson(
      personHandle: handle,
      nameComponents: nil,
      displayName: "A7 MUSIC",
      image: nil,
      contactIdentifier: nil,
      customIdentifier: "a7music.quick.download"
    )
    let groupName = INSpeakableString(spokenPhrase: "A7 MUSIC")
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
  }

  private func openHostUrlViaResponderChain(_ url: URL) {
    var responder: UIResponder? = self
    let openSelector = sel_registerName("openURL:")
    while let current = responder {
      if current.responds(to: openSelector) {
        _ = current.perform(openSelector, with: url as NSURL)
        return
      }
      responder = current.next
    }
  }

  private func completeExtension() {
    extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
  }
}
`;

function buildExtensionInfoPlist(appVersion) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key>
  <string>A7 MUSIC</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key>
  <string>${appVersion}</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionAttributes</key>
    <dict>
      <key>IntentsSupported</key>
      <array>
        <string>INSendMessageIntent</string>
      </array>
      <key>NSExtensionActivationRule</key>
      <dict>
        <key>NSExtensionActivationSupportsText</key>
        <true/>
        <key>NSExtensionActivationSupportsWebPageWithMaxCount</key>
        <integer>1</integer>
        <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
        <integer>1</integer>
      </dict>
    </dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.share-services</string>
    <key>NSExtensionPrincipalClass</key>
    <string>$(PRODUCT_MODULE_NAME).ShareViewController</string>
  </dict>
</dict>
</plist>
`;
}

const EXTENSION_ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${APP_GROUP_ID}</string>
  </array>
</dict>
</plist>
`;

/**
 * Expo Config Plugin: Adds native iOS Share Extension (A7ShareExtension),
 * shared App Group (group.com.a7music.shared), and Siri Share Suggestions
 * (INSendMessageIntent) for instant 1-tap sharing from any iOS app.
 */
function withShareExtension(config) {
  const bundleIdentifier = config.ios?.bundleIdentifier || 'com.a77jmilo.myapp';
  const extensionBundleId = `${bundleIdentifier}.${EXTENSION_NAME}`;
  const appVersion = config.version || '1.6.5';

  // 1. Add App Group entitlement to Host App
  config = withEntitlementsPlist(config, (mod) => {
    const existingGroups = Array.isArray(mod.modResults['com.apple.security.application-groups'])
      ? mod.modResults['com.apple.security.application-groups']
      : [];
    if (!existingGroups.includes(APP_GROUP_ID)) {
      existingGroups.push(APP_GROUP_ID);
    }
    mod.modResults['com.apple.security.application-groups'] = existingGroups;
    return mod;
  });

  // 2. Register INSendMessageIntent in Host App Info.plist for Siri Share Suggestions
  config = withInfoPlist(config, (mod) => {
    const activityTypes = Array.isArray(mod.modResults.NSUserActivityTypes)
      ? mod.modResults.NSUserActivityTypes
      : [];
    if (!activityTypes.includes('INSendMessageIntent')) {
      activityTypes.push('INSendMessageIntent');
    }
    mod.modResults.NSUserActivityTypes = activityTypes;
    return mod;
  });

  // 3. Write native Swift, Info.plist, and Entitlements files into ios/A7ShareExtension
  config = withDangerousMod(config, [
    'ios',
    async (mod) => {
      const extDir = path.join(mod.modRequest.platformProjectRoot, EXTENSION_NAME);
      fs.mkdirSync(extDir, { recursive: true });
      fs.writeFileSync(
        path.join(extDir, 'ShareViewController.swift'),
        SHARE_VIEW_CONTROLLER_SWIFT,
        'utf8'
      );
      fs.writeFileSync(
        path.join(extDir, 'Info.plist'),
        buildExtensionInfoPlist(appVersion),
        'utf8'
      );
      fs.writeFileSync(
        path.join(extDir, `${EXTENSION_NAME}.entitlements`),
        EXTENSION_ENTITLEMENTS,
        'utf8'
      );
      return mod;
    },
  ]);

  // 4. Register A7ShareExtension target, build phases, frameworks & target dependency in .pbxproj
  config = withXcodeProject(config, (mod) => {
    const pbx = mod.modResults;

    // Idempotent check: skip if target already exists (handles quoted or unquoted PBXNativeTarget names)
    const nativeTargets = pbx.pbxNativeTargetSection() || {};
    const alreadyExists = Object.values(nativeTargets).some(
      (t) => t && typeof t === 'object' && String(t.name || '').replace(/^"|"$/g, '') === EXTENSION_NAME
    );
    if (alreadyExists) {
      return mod;
    }

    // Ensure required pbxproj object sections exist on single-target Expo templates
    const objs = pbx.hash.project.objects;
    objs.PBXCopyFilesBuildPhase = objs.PBXCopyFilesBuildPhase || {};
    objs.PBXTargetDependency = objs.PBXTargetDependency || {};
    objs.PBXContainerItemProxy = objs.PBXContainerItemProxy || {};

    const firstTarget = pbx.getFirstTarget();
    const extTarget = pbx.addTarget(
      EXTENSION_NAME,
      'app_extension',
      EXTENSION_NAME,
      extensionBundleId
    );

    // Create PBXGroup for extension source & metadata files
    const extGroup = pbx.addPbxGroup(
      ['ShareViewController.swift', 'Info.plist', `${EXTENSION_NAME}.entitlements`],
      EXTENSION_NAME,
      EXTENSION_NAME
    );

    // Attach extension group to main project root group
    const mainGroupKey = pbx.getFirstProject().firstProject.mainGroup;
    pbx.addToPbxGroup(extGroup.uuid, mainGroupKey);

    // Add build phases to extension target
    pbx.addBuildPhase(
      ['ShareViewController.swift'],
      'PBXSourcesBuildPhase',
      'Sources',
      extTarget.uuid
    );
    pbx.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', extTarget.uuid);
    pbx.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', extTarget.uuid);

    // Link required Apple system frameworks cleanly
    for (const fw of ['Foundation.framework', 'UIKit.framework', 'UniformTypeIdentifiers.framework', 'Intents.framework']) {
      pbx.addFramework(fw, { target: extTarget.uuid, link: true });
    }

    // Ensure host app depends on extension target exactly once before Embed App Extensions runs
    if (firstTarget?.uuid && extTarget?.uuid) {
      const existingDeps = Object.values(objs.PBXTargetDependency || {});
      const hasDep = existingDeps.some(
        (d) => d && typeof d === 'object' && d.target === extTarget.uuid
      );
      if (!hasDep) {
        pbx.addTargetDependency(firstTarget.uuid, [extTarget.uuid]);
      }
    }

    // Apply clean iOS 16.4+ / Swift 5.9 / unsigned-friendly build settings on Debug & Release
    const configurations = pbx.pbxXCBuildConfigurationSection();
    const extConfigListId = extTarget.pbxNativeTarget.buildConfigurationList;
    const configLists = pbx.pbxXCConfigurationList();
    const extConfigList = configLists[extConfigListId];
    const extConfigIds = (extConfigList?.buildConfigurations || []).map((c) => c.value);

    for (const cfgId of extConfigIds) {
      const cfg = configurations[cfgId];
      if (!cfg?.buildSettings) continue;
      Object.assign(cfg.buildSettings, {
        PRODUCT_BUNDLE_IDENTIFIER: `"${extensionBundleId}"`,
        PRODUCT_NAME: `"${EXTENSION_NAME}"`,
        INFOPLIST_FILE: `"${EXTENSION_NAME}/Info.plist"`,
        CODE_SIGN_ENTITLEMENTS: `"${EXTENSION_NAME}/${EXTENSION_NAME}.entitlements"`,
        SWIFT_VERSION: '5.9',
        SWIFT_STRICT_CONCURRENCY: 'minimal',
        IPHONEOS_DEPLOYMENT_TARGET: '16.4',
        TARGETED_DEVICE_FAMILY: '"1,2"',
        MARKETING_VERSION: `"${appVersion}"`,
        CURRENT_PROJECT_VERSION: '1',
        SKIP_INSTALL: 'YES',
        APPLICATION_EXTENSION_API_ONLY: 'YES',
        GENERATE_INFOPLIST_FILE: 'NO',
        CODE_SIGN_STYLE: 'Automatic',
        CLANG_ENABLE_MODULES: 'YES',
        SWIFT_EMIT_LOC_STRINGS: 'NO',
        ENABLE_USER_SCRIPT_SANDBOXING: 'NO',
        LD_RUNPATH_SEARCH_PATHS:
          '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
      });
    }

    return mod;
  });

  return config;
}

module.exports = withShareExtension;
