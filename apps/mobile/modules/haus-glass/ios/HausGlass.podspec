# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
Pod::Spec.new do |s|
  s.name           = 'HausGlass'
  s.version        = '0.1.0'
  s.summary        = 'Blur that grows, and lists that fade at their ends'
  s.homepage       = 'https://github.com/resonaura/haus'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Haus contributors'
  s.source         = { :path => '.' }
  s.platforms      = { :ios => '16.0', :tvos => '16.0' }
  s.swift_version  = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'UIKit'
  s.source_files   = '*.swift'
end
