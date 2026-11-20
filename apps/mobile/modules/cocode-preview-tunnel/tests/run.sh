#!/bin/bash
set -euo pipefail
module_dir=$(cd "$(dirname "$0")/.." && pwd)
output=$(mktemp -d)
trap 'rm -rf "$output"' EXIT
xcrun --sdk macosx swiftc \
  "$module_dir/ios/CoCodeHttpHostRewriter.swift" "$module_dir/ios/CoCodeLoopback.swift" \
  "$module_dir/tests/main.swift" \
  -o "$output/rewriter-tests"
"$output/rewriter-tests"
