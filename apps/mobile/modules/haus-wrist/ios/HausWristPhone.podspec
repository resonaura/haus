# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
# The core of the watch app is the pod HausWrist, and a Podfile takes a name once.
Pod::Spec.new do |s|
  s.name           = 'HausWristPhone'
  s.version        = '0.1.0'
  s.summary        = 'The radio between the phone and its Apple Watch'
  s.homepage       = 'https://github.com/resonaura/haus'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Haus contributors'
  s.source         = { :path => '.' }
  s.platforms      = { :ios => '16.0' }
  s.swift_version  = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'WatchConnectivity'
  s.source_files   = '*.swift'
end
