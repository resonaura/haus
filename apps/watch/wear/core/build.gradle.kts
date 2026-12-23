// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
plugins {
  id("org.jetbrains.kotlin.jvm")
  id("org.jetbrains.kotlin.plugin.serialization")
}

kotlin { jvmToolchain(17) }

dependencies {
  api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
  testImplementation(kotlin("test"))
}

tasks.test {
  useJUnitPlatform()
  val vectors = rootProject.file("../vectors/wrist.json")
  inputs.file(vectors)
  systemProperty("haus.vectors", vectors.path)
}
