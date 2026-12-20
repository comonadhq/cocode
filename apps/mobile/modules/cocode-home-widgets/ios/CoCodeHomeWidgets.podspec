Pod::Spec.new do |s|
  s.name = 'CoCodeHomeWidgets'
  s.version = '1.0.0'
  s.summary = 'Native bridge for CoCode iOS Home Screen widgets and App Intents.'
  s.author = 'CoCode Tools'
  s.homepage = 'https://cocode.com'
  s.platform = :ios, '18.0'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
  s.frameworks = 'WidgetKit'
  s.source_files = '*.swift'
end
