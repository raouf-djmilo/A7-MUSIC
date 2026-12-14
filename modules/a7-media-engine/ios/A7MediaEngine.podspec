require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name             = 'A7MediaEngine'
  s.version          = package['version']
  s.summary          = package['description']
  s.description      = package['description']
  s.license          = 'MIT'
  s.author           = 'A7 MUSIC'
  s.homepage         = 'https://github.com/raouf-djmilo/A7-MUSIC'
  s.platforms        = { :ios => '16.4' }
  s.swift_version    = '5.9'
  s.source           = { git: 'https://github.com/raouf-djmilo/A7-MUSIC.git' }
  s.static_framework = true
  s.frameworks       = 'Foundation', 'Security', 'SystemConfiguration', 'CoreFoundation', 'UIKit', 'AVFoundation', 'CoreMedia', 'CoreGraphics', 'CoreVideo', 'Intents'
  s.libraries        = 'resolv', 'c++'
  s.dependency 'ExpoModulesCore'
  s.source_files     = '**/*.{h,m,swift}'
  s.vendored_frameworks = 'Frameworks/A7MediaCore.xcframework'
  s.preserve_paths      = 'Frameworks/A7MediaCore.xcframework/**/*', 'Generated/**/*'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'SWIFT_STRICT_CONCURRENCY' => 'minimal',
    'HEADER_SEARCH_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/Frameworks/A7MediaCore.xcframework/ios-arm64/Headers" "$(PODS_XCFRAMEWORKS_BUILD_DIR)/A7MediaCore"',
    'SWIFT_INCLUDE_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/Frameworks/A7MediaCore.xcframework/ios-arm64/Headers" "$(PODS_XCFRAMEWORKS_BUILD_DIR)/A7MediaCore"',
    'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => ''
  }
end
