require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'CoCodeZstdNative'
  s.version = package['version']
  s.summary = 'zstd stream decoder for CoCode socket frames.'
  s.description = 'Decodes the zstd frames of the CoCode server socket with the vendored single-file decoder.'
  s.homepage = 'https://cocode.com'
  s.license = { :type => 'UNLICENSED' }
  s.author = { 'CoCode Tools' => 'hello@cocode.com' }
  s.platforms = { :ios => min_ios_version_supported }
  s.source = { :path => '.' }
  s.source_files = 'cpp/**/*.{cpp,hpp}', 'Vendor/zstd/zstddeclib.c', 'Vendor/zstd/include/*.h'
  s.public_header_files = []
  # Unoptimized, the decoder is several times slower, so Debug builds use -O2 too.
  s.compiler_flags = '-O2'
  s.pod_target_xcconfig = {
    'HEADER_SEARCH_PATHS' => '$(inherited) "${PODS_TARGET_SRCROOT}/cpp" "${PODS_TARGET_SRCROOT}/Vendor/zstd/include"',
  }

  load 'nitrogen/generated/ios/CoCodeZstdNative+autolinking.rb'
  add_nitrogen_files(s)

  s.dependency 'React-jsi'
  s.dependency 'React-callinvoker'
  install_modules_dependencies(s)
end
