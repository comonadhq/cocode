#!/bin/bash
set -euo pipefail
module_dir=$(cd "$(dirname "$0")/.." && pwd)
sdk=$(xcrun --sdk macosx --show-sdk-path)
compiler=$(xcrun --find swiftc)
output=$(mktemp -d)
trap 'rm -rf "$output"' EXIT
python3 - "$module_dir" "$output" <<'PYTHON'
import sys
from pathlib import Path
module, output = Path(sys.argv[1]), Path(sys.argv[2])
expo_stubs = """
public final class AppContext {}
open class ExpoView: UIView {}
public final class Promise { func resolve(_ value: Any?) {} }
"""
def source(name):
    return (module / "ios" / f"{name}.swift").read_text()
(output / "presentation.swift").write_text(
    source("CoCodeNativePresentation").replace("import ExpoModulesCore\n", "") + expo_stubs)
# Mac Catalyst has no QLPreviewController.canPreview.
missing_on_mac = "QLPreviewController.canPreview(file as NSURL)"
assert source("CoCodeNativeFilePresentation").count(missing_on_mac) == 1
(output / "file.swift").write_text(source("CoCodeNativeFilePresentation").replace(missing_on_mac, "true"))
(output / "main.swift").write_text(
    source("CoCodeNativeImageViewer") + "\n" + (module / "tests/ios/main.swift").read_text())
PYTHON
sources=()
for name in CoCodeImageGalleryOrder CoCodeNativeImageMarkup; do
  [ -f "$module_dir/ios/$name.swift" ] && sources+=("$module_dir/ios/$name.swift")
done
"$compiler" -target "$(uname -m)-apple-ios18.0-macabi" -sdk "$sdk" \
  -F "$sdk/System/iOSSupport/System/Library/Frameworks" \
  ${sources[@]+"${sources[@]}"} "$output"/*.swift -o "$output/viewer-tests"
"$output/viewer-tests"
