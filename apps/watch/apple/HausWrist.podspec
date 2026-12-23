# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
Pod::Spec.new do |s|
  s.name          = 'HausWrist'
  s.version       = '0.1.0'
  s.summary       = 'What a watch knows of a home and does with it'
  s.homepage      = 'https://github.com/resonaura/haus'
  s.license       = 'GPL-3.0-or-later'
  s.author        = 'Haus contributors'
  s.source        = { :path => '.' }
  s.platforms     = { :watchos => '10.0' }
  s.swift_version = '5.9'
  s.source_files  = 'Sources/HausWrist/*.swift'
end
