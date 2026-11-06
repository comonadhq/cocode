Pod::Spec.new do |s|
  s.name = 'CoCodeVoiceTranscription'
  s.version = '1.0.0'
  s.summary = 'Local recording conversion for CoCode dictation.'
  s.author = 'CoCode Tools'
  s.homepage = 'https://cocode.com'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'AudioToolbox'
end
