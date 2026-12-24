// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.glass

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/** Lengths are in density-independent pixels. */
data class Lens(
  var cornerRadius: Float = 0f,
  var bevel: Float = 0f,
  var refraction: Float = 0f,
  var dispersion: Float = 0f,
  var saturation: Float = 1f,
)

@SuppressLint("ViewConstructor")
class HausLensView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  val lens = Lens()

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    bend()
  }

  fun bend() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val visible = width > 0 && height > 0 && lens.bevel > 0f && lens.refraction > 0f
    setRenderEffect(if (visible) effect() else null)
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private fun effect(): RenderEffect {
    val density = resources.displayMetrics.density
    val halfHeight = minOf(width, height) / 2f
    val shader = RuntimeShader(LENS)
    shader.setFloatUniform("size", width.toFloat(), height.toFloat())
    shader.setFloatUniform("density", density)
    shader.setFloatUniform("radius", (lens.cornerRadius * density).coerceIn(0f, halfHeight))
    shader.setFloatUniform("bevel", (lens.bevel * density).coerceAtMost(halfHeight))
    shader.setFloatUniform("refraction", lens.refraction)
    shader.setFloatUniform("dispersion", lens.dispersion)
    shader.setFloatUniform("saturation", lens.saturation)
    return RenderEffect.createRuntimeShaderEffect(shader, "backdrop")
  }

  private companion object {
    /** The optics of `liquid-glass.wgsl` in KGX, so that glass looks alike on every platform. */
    const val LENS = """
uniform shader backdrop;
uniform float2 size;
uniform float density;
uniform float radius;
uniform float bevel;
uniform float refraction;
uniform float dispersion;
uniform float saturation;

const float IOR = 1.5;

float edge(float2 p) {
  float2 q = abs(p) - size * 0.5 + radius;
  return length(max(q, float2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
}

float bend(float inside) {
  float u = clamp(1.0 - inside / bevel, 0.0, 1.0);
  float slope = asin(u * u * (3.0 - 2.0 * u) * 0.86);
  float inner = asin(sin(slope) / IOR);
  return tan(slope - inner) * 1.32 * smoothstep(0.0, 2.8 * density, inside);
}

half3 at(float2 p) {
  return backdrop.eval(clamp(p, float2(0.5), size - 0.5)).rgb;
}

half4 main(float2 point) {
  float2 p = point - size * 0.5;
  float inside = max(-edge(p), 0.0);
  half3 color = at(point);
  if (inside < bevel) {
    float2 slope = float2(
      edge(p + float2(0.75, 0.0)) - edge(p - float2(0.75, 0.0)),
      edge(p + float2(0.0, 0.75)) - edge(p - float2(0.0, 0.75)));
    float2 outward = slope / max(length(slope), 0.0001);
    float amount = bend(inside);
    float2 shift = outward * amount * min(bevel * 1.25, 20.0 * density) * refraction;
    float2 split = outward * amount * 3.8 * density * dispersion;
    color = half3(at(point - shift - split).r, at(point - shift).g, at(point - shift + split).b);
  }
  float grey = dot(float3(color), float3(0.2126, 0.7152, 0.0722));
  return half4(half3(clamp(mix(float3(grey), float3(color), saturation), 0.0, 1.0)), 1.0);
}
"""
  }
}
