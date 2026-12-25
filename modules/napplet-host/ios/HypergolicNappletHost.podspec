require 'json'
require_relative 'NativeDependencyNotices'

HypergolicNativeDependencyNotices.verify(File.join(__dir__, 'Resources', 'notices'), File.expand_path('../../..', __dir__))

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

repo = File.expand_path('../../..', __dir__)
unless ['index.html', 'host.js', 'assets-manifest.json', 'fixture-release.json'].all? { |name| File.file?(File.join(__dir__, 'Resources', 'runtime', name)) }
  raise 'Failed to prepare the embedded runtime' unless system('node', File.join(repo, 'scripts/build-runtime.mjs'), chdir: repo)
end

Pod::Spec.new do |s|
  s.name = 'HypergolicNappletHost'
  s.version = package['version']
  s.summary = 'Restricted bundled napplet host for Hypergolic'
  s.description = 'A local Expo WKWebView host with native generation-bound diagnostics.'
  s.license = { :type => 'MIT' }
  s.author = 'Hypergolic contributors'
  s.homepage = 'https://github.com/nostrocket/hypergolic'
  s.source = { :git => 'https://github.com/nostrocket/hypergolic.git' }
  # Explicit integration candidate: public chooser cancellation requires 18.4.
  s.platforms = { :ios => '18.4' }
  s.swift_version = '6.0'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WebKit', 'CryptoKit', 'Network', 'Security', 'AVFoundation', 'GameController', 'CoreBluetooth'
  runtime_phase = {
    :name => 'Check reviewed Hypergolic runtime',
    :script => 'set -eu
cd "$PODS_TARGET_SRCROOT/../../.."
if [ -f ios/.xcode.env ]; then . ios/.xcode.env; fi
if [ -f ios/.xcode.env.local ]; then . ios/.xcode.env.local; fi
export PATH="$(dirname "${NODE_BINARY:-node}"):$PATH"
"${NODE_BINARY:-node}" scripts/build-runtime.mjs --check-ios',
    :execution_position => :before_compile
  }
  s.source_files = '**/*.swift', 'BodyVerifier/*.{cpp,h}'
  s.public_header_files = 'BodyVerifier/*.h'
  s.libraries = 'c++', 'sqlite3'
  bundles = { 'HypergolicNappletHostAssets' => ['Resources/runtime/*', 'Resources/svg/resource-svg.html', 'Resources/notices/*', 'Resources/shell-notices/*'] }
  settings = { 'DEFINES_MODULE' => 'YES', 'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17' }
  if ENV['HYPERGOLIC_FIPS'] == '1'
    bundles['HypergolicFipsNotices'] = ['FipsCore/Attribution.txt']
    settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = '$(inherited) HYPERGOLIC_FIPS'
    settings['SWIFT_INCLUDE_PATHS'] = '$(inherited) "$(PODS_TARGET_SRCROOT)/FipsCore"'
    s.script_phases = [runtime_phase, {
      :name => 'Build the pinned FIPS iOS library',
      :script => 'sh "$PODS_TARGET_SRCROOT/FipsCore/build.sh"',
      :execution_position => :before_compile,
      :always_out_of_date => '1',
      :input_files => ['$(BUILT_PRODUCTS_DIR)/HypergolicFipsNotices.bundle/Info.plist'],
      :output_files => ['$(BUILT_PRODUCTS_DIR)/libhypergolic_fips.a']
    }]
    s.user_target_xcconfig = {
      'LIBRARY_SEARCH_PATHS' => '$(inherited) "$(PODS_CONFIGURATION_BUILD_DIR)/HypergolicNappletHost"',
      'OTHER_LDFLAGS' => '$(inherited) -lhypergolic_fips'
    }
  else
    s.script_phase = runtime_phase
  end
  # Simulator-only test builds: `HYPERGOLIC_SIMULATOR_IDENTITY=1 pod install`. Device builds then fail to compile.
  if ENV['HYPERGOLIC_SIMULATOR_IDENTITY'] == '1'
    settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = [settings['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] || '$(inherited)', 'HYPERGOLIC_SIMULATOR_IDENTITY'].join(' ')
  end
  s.resource_bundles = bundles
  s.pod_target_xcconfig = settings
end
