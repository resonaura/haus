// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
import com.android.build.api.variant.LibraryAndroidComponentsExtension

plugins {
  id("com.android.application") version "9.2.0" apply false
  id("com.android.library") version "9.2.0" apply false
  id("org.jetbrains.kotlin.jvm") version "2.3.0" apply false
  id("org.jetbrains.kotlin.plugin.compose") version "2.3.0" apply false
  id("org.jetbrains.kotlin.plugin.serialization") version "2.3.0" apply false
}

// Compose 1.13.1 asks everything that uses it for 37.1. `@kgx/watch` 0.1.0-alpha.3 says 37.
// Without the packages of pnpm there is no such project, and only `:core` can be built.
findProject(":kgx-watch")?.run {
  plugins.withId("com.android.library") {
    extensions.configure<LibraryAndroidComponentsExtension> {
      finalizeDsl { it.compileSdk { version = release(37) { minorApiLevel = 1 } } }
    }
  }
}
