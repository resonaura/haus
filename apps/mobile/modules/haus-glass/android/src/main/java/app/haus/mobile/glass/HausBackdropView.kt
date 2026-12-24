// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
package app.haus.mobile.glass

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import kotlin.math.ceil
import kotlin.math.pow

/** A blur as wide as in a browser. Android counts its radius in a way of its own. */
@RequiresApi(Build.VERSION_CODES.S)
private fun blur(sigma: Float): RenderEffect? {
  val radius = (sigma - 0.5f) / 0.57735f
  if (radius <= 0f) return null
  return RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
}

/** What is behind, blurred, and since Android 13 bent at the edge as thick glass bends it. */
@SuppressLint("ViewConstructor")
class HausBackdropView(context: Context, appContext: AppContext) :
  HausSheetView(context, appContext) {
  var sigma = 0f
  var cornerRadius = 0f
  var bevel = 0f
  var refraction = 0f
  var dispersion = 0f
  var saturation = 1f

  @get:RequiresApi(Build.VERSION_CODES.S)
  private val node by lazy { RenderNode("haus-glass") }

  @RequiresApi(Build.VERSION_CODES.S)
  override fun paint(canvas: Canvas) {
    val margin = ceil(sigma * density * 3).toInt()
    record(node, margin)
    val soft = blur(sigma * density)
    val bends = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && bevel > 0f
    node.setRenderEffect(if (bends) lens(margin, soft) else soft)
    canvas.clipRect(0, 0, width, height)
    canvas.drawRenderNode(node)
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private fun lens(margin: Int, soft: RenderEffect?): RenderEffect {
    val half = minOf(width, height) / 2f
    val shader = RuntimeShader(LENS)
    shader.setFloatUniform("origin", margin.toFloat())
    shader.setFloatUniform("size", width.toFloat(), height.toFloat())
    shader.setFloatUniform("density", density)
    shader.setFloatUniform("radius", (cornerRadius * density).coerceIn(0f, half))
    shader.setFloatUniform("bevel", (bevel * density).coerceAtMost(half))
    shader.setFloatUniform("refraction", refraction)
    shader.setFloatUniform("dispersion", dispersion)
    shader.setFloatUniform("saturation", saturation)
    val bent = RenderEffect.createRuntimeShaderEffect(shader, "backdrop")
    return if (soft == null) bent else RenderEffect.createChainEffect(bent, soft)
  }

  private companion object {
    /** The optics of `liquid-glass.wgsl` in KGX, so that glass looks alike on every platform. */
    const val LENS = """
uniform shader backdrop;
uniform float origin;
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

half4 main(float2 point) {
  float2 p = point - origin - size * 0.5;
  float inside = max(-edge(p), 0.0);
  half4 color = backdrop.eval(point);
  if (inside < bevel) {
    float2 slope = float2(
      edge(p + float2(0.75, 0.0)) - edge(p - float2(0.75, 0.0)),
      edge(p + float2(0.0, 0.75)) - edge(p - float2(0.0, 0.75)));
    float2 outward = slope / max(length(slope), 0.0001);
    float amount = bend(inside);
    float2 shift = outward * amount * min(bevel * 1.25, 20.0 * density) * refraction;
    float2 split = outward * amount * 3.8 * density * dispersion;
    half4 middle = backdrop.eval(point - shift);
    color = half4(
      backdrop.eval(point - shift - split).r, middle.g,
      backdrop.eval(point - shift + split).b, middle.a);
  }
  float grey = dot(float3(color.rgb), float3(0.2126, 0.7152, 0.0722));
  float3 vivid = mix(float3(grey), float3(color.rgb), saturation);
  return half4(half3(clamp(vivid, float3(0.0), float3(color.a))), color.a);
}
"""
  }
}

/**
 * A blur that grows from nothing to [sigma] at one edge. Each step is twice as soft as the one
 * before and fades in over it, so there is no line where any of them begins.
 */
@SuppressLint("ViewConstructor")
class HausProgressiveView(context: Context, appContext: AppContext) :
  HausSheetView(context, appContext) {
  var sigma = 0f
  var start = 0f
  var fromTop = true

  private val mask = Paint()

  @get:RequiresApi(Build.VERSION_CODES.S)
  private val behind by lazy { RenderNode("haus-behind") }

  @get:RequiresApi(Build.VERSION_CODES.S)
  private val steps by lazy { List(STEPS) { RenderNode("haus-blur-$it") } }

  @RequiresApi(Build.VERSION_CODES.S)
  override fun paint(canvas: Canvas) {
    val margin = ceil(sigma * density * 3).toInt()
    val (w, h) = width.toFloat() to height.toFloat()
    mask.blendMode = BlendMode.DST_IN
    record(behind, margin)
    behind.setPosition(0, 0, width + 2 * margin, height + 2 * margin)
    canvas.clipRect(0f, 0f, w, h)
    steps.forEachIndexed { index, node ->
      // Where the blur should be this wide, if it grows evenly from `start` to the edge.
      val full = 2f.pow(index + 1 - STEPS)
      val before = if (index == 0) 0f else full / 2
      node.setPosition(-margin, -margin, width + margin, height + margin)
      node.beginRecording().drawRenderNode(behind)
      node.endRecording()
      node.setRenderEffect(blur(sigma * density * full))
      val layer = canvas.saveLayer(0f, 0f, w, h, null)
      canvas.drawRenderNode(node)
      mask.shader = LinearGradient(
        0f, line(before, h), 0f, line(full, h), 0x00000000, 0xFF000000.toInt(), Shader.TileMode.CLAMP,
      )
      canvas.drawRect(0f, 0f, w, h, mask)
      canvas.restoreToCount(layer)
    }
  }

  private fun line(part: Float, height: Float): Float {
    val along = start + (1 - start) * part
    return height * if (fromTop) 1 - along else along
  }

  private companion object {
    const val STEPS = 5
  }
}
