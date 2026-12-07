#!/usr/bin/env bash
set -euo pipefail

# Builds A7MediaCore.xcframework + UniFFI Swift bindings for iOS (device arm64, optional simulator)
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
RUST_DIR="$ROOT_DIR/native/a7-media-core"
OUT_IOS_DIR="$ROOT_DIR/modules/a7-media-engine/ios"
GENERATED_DIR="$OUT_IOS_DIR/Generated"
FRAMEWORKS_DIR="$OUT_IOS_DIR/Frameworks"
XCFRAMEWORK_OUT="$FRAMEWORKS_DIR/A7MediaCore.xcframework"
TARGET_IOS="aarch64-apple-ios"

INCLUDE_SIM="${A7_BUILD_IOS_SIM:-0}"
TARGET_SIM="aarch64-apple-ios-sim"

echo "🦀 Building A7 Media Core (Rust -> iOS XCFramework)..."
cd "$RUST_DIR"

rustup target add "$TARGET_IOS"
if [ "$INCLUDE_SIM" = "1" ]; then
  rustup target add "$TARGET_SIM"
fi

# Build device staticlib
export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.4}"
cargo build --release --package a7-media-core --target "$TARGET_IOS"

DEVICE_LIB="$RUST_DIR/target/$TARGET_IOS/release/liba7_media_core.a"
if [ ! -f "$DEVICE_LIB" ]; then
  echo "❌ Missing compiled Rust static library: $DEVICE_LIB"
  exit 1
fi

rm -rf "$GENERATED_DIR" "$XCFRAMEWORK_OUT"
mkdir -p "$GENERATED_DIR" "$FRAMEWORKS_DIR"

HEADERS_STAGE="$RUST_DIR/target/xcframework-headers"
rm -rf "$HEADERS_STAGE"
mkdir -p "$HEADERS_STAGE"

# Generate Swift sources, C FFI header, and XCFramework modulemap via uniffi-bindgen-swift
cargo run --release --package uniffi-bindgen -- "$DEVICE_LIB" "$GENERATED_DIR" --swift-sources
cargo run --release --package uniffi-bindgen -- "$DEVICE_LIB" "$HEADERS_STAGE" --headers
cargo run --release --package uniffi-bindgen -- "$DEVICE_LIB" "$HEADERS_STAGE" --xcframework --modulemap --modulemap-filename module.modulemap

if [ "$INCLUDE_SIM" = "1" ]; then
  cargo build --release --package a7-media-core --target "$TARGET_SIM"
  SIM_LIB="$RUST_DIR/target/$TARGET_SIM/release/liba7_media_core.a"
  xcodebuild -create-xcframework \
    -library "$DEVICE_LIB" -headers "$HEADERS_STAGE" \
    -library "$SIM_LIB" -headers "$HEADERS_STAGE" \
    -output "$XCFRAMEWORK_OUT"
else
  xcodebuild -create-xcframework \
    -library "$DEVICE_LIB" -headers "$HEADERS_STAGE" \
    -output "$XCFRAMEWORK_OUT"
fi

echo "✅ Generated Swift bindings in $GENERATED_DIR"
echo "✅ Built $XCFRAMEWORK_OUT ($(du -sh "$XCFRAMEWORK_OUT" | cut -f1))"
