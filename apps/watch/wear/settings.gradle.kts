// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
pluginManagement {
  repositories {
    google()
    mavenCentral()
    gradlePluginPortal()
  }
}

dependencyResolutionManagement {
  repositories {
    google()
    mavenCentral()
  }
}

rootProject.name = "haus-wear"

// `./gradlew :core:test` needs a JDK and nothing of Android.
include(":core")

// The controls of KGX come from the package that the rest of Haus uses.
val kgx = file("../node_modules/@kgx/watch/android")
if (kgx.isDirectory) {
  include(":kgx-watch", ":app")
  project(":kgx-watch").projectDir = kgx
}
