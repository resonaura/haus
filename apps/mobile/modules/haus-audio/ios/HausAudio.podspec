# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
Pod::Spec.new do |s|
  s.name           = 'HausAudio'
  s.version        = '0.1.0'
  s.summary        = 'Haus native iOS audio routing and ReplayKit broadcast capture configuration'
  s.homepage       = 'https://github.com/resonaura/haus'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Haus contributors'
  s.source         = { :path => '.' }
  s.platform       = :ios, '16.0'
  s.swift_version  = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'AVFoundation', 'AVKit', 'ReplayKit'
  s.source_files   = 'HausAudioModule.swift', 'HausAudioCalibrationRecorder.swift'
end
