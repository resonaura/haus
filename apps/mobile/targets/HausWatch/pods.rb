# SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
platform :watchos, '10.0'

pod 'HausWrist', :path => '../../watch/apple'
pod 'KgxWatch', :path => File.join(File.dirname(`node --print "require.resolve('@kgx/watch/package.json')"`.strip), 'apple')
