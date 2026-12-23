// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.plugin.compose")
  id("org.jetbrains.kotlin.plugin.serialization")
}

android {
  namespace = "app.haus.watch"
  compileSdk { version = release(37) { minorApiLevel = 1 } }
  defaultConfig {
    // The phone and the watch find each other by this name and by the same signature.
    applicationId = "app.haus.mobile"
    minSdk = 30
    targetSdk = 36
    // Google Play takes both under one name, so the watch counts in a range of its own.
    versionCode = 100_001
    versionName = "0.1.0"
  }
  buildFeatures { compose = true }
  buildTypes { release { isMinifyEnabled = true } }
}

kotlin { jvmToolchain(17) }

dependencies {
  implementation(project(":core"))
  implementation(project(":kgx-watch"))
  implementation("androidx.activity:activity-compose:1.12.0")
  implementation("androidx.compose.foundation:foundation:1.13.1")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
  implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.10.0")
  implementation("androidx.wear:wear:1.4.0")
  implementation("androidx.wear.compose:compose-navigation:1.7.2")
  implementation("androidx.wear.tiles:tiles:1.6.2")
  implementation("androidx.wear.protolayout:protolayout:1.4.2")
  implementation("androidx.wear.watchface:watchface-complications-data-source-ktx:1.3.0")
  implementation("com.google.android.gms:play-services-wearable:19.0.0")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-guava:1.10.2")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")
}
