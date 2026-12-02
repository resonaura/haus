// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright © 2026 Andrii Vynohradov. All rights reserved.
// Haus Liquid Glass optical refraction, prism dispersion, and rim highlight fragment shader.

precision highp float;

uniform sampler2D u_backdrop;
uniform vec2 u_resolution;
uniform float u_scale;
uniform float u_ior;
uniform float u_corner_radius;
uniform float u_bevel_width;
uniform float u_refraction_dial;
uniform float u_dispersion;
uniform float u_saturation;
uniform float u_edge_highlight;
uniform float u_specular_dial;
uniform float u_darkened_edge;
uniform float u_native_rim;
uniform vec4 u_tint_color;
uniform float u_tint_opacity;
uniform float u_is_dark;
uniform float u_magnification;

in vec2 v_uv;
out vec4 fragColor;

#include "./glass-rim.glsl"
#include "./continuous-corner.glsl"

vec3 applySaturation(vec3 col, float s) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    return mix(vec3(luma), col, s);
}

float ign(vec2 fc) {
    return fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715))));
}

float hausBevelDisp(float insidePx, float zR, float ior, float scale) {
    float u = clamp(1.0 - (insidePx / zR), 0.0, 1.0);
    float uSmooth = u * u * (3.0 - 2.0 * u);
    float meniscus = smoothstep(0.0, 2.8 * scale, insidePx);
    float sinI = uSmooth * 0.86;
    float thetaI = asin(sinI);
    float thetaT = asin(clamp(sinI / max(ior, 1.05), -0.999, 0.999));
    return tan(thetaI - thetaT) * 1.32 * meniscus;
}

void main() {
    vec2 sz = u_resolution;
    vec2 halfSize = sz * 0.5;
    vec2 p = (v_uv - 0.5) * sz;

    vec3 shape = hausGlassShape(p, halfSize, u_corner_radius);
    float sdf = shape.x;
    vec2 sdfGradient = shape.yz;
    float inside = -sdf;

    float aa = max(1.0, length(sdfGradient));
    float aaMask = 1.0 - smoothstep(-aa * 0.8, aa * 0.8, sdf);
    if (aaMask <= 0.001) {
        fragColor = vec4(0.0);
        return;
    }

    float scale = max(u_scale, 1.0);
    float zR = max(u_bevel_width, 4.0 * scale);
    float gradEps = 0.75 * scale;
    float sdfDx = hausGlassShape(p + vec2(gradEps, 0.0), halfSize, u_corner_radius).x
        - hausGlassShape(p - vec2(gradEps, 0.0), halfSize, u_corner_radius).x;
    float sdfDy = hausGlassShape(p + vec2(0.0, gradEps), halfSize, u_corner_radius).x
        - hausGlassShape(p - vec2(0.0, gradEps), halfSize, u_corner_radius).x;
    vec2 gradRaw = vec2(sdfDx, sdfDy);
    float gradLen = length(gradRaw);
    vec2 nEdge = gradLen > 0.0001 ? (gradRaw / gradLen) : normalize(sdfGradient + vec2(0.0001));
    vec2 normP = clamp(p / max(halfSize, vec2(1.0)), vec2(-1.0), vec2(1.0));
    vec2 nCorner = normalize(normP + vec2(0.0001));
    vec2 nOut = normalize(nEdge * 0.88 + nCorner * 0.12);

    float mag = u_magnification > 0.01 ? clamp(u_magnification, 0.5, 2.5) : 1.0;
    float zoomFactor = 1.0 - (1.0 / mag);
    float edgeAmount = min(zR * 1.25, 20.0 * scale) * u_refraction_dial;
    float refrSign = u_refraction_dial >= 0.0 ? 1.0 : -1.0;
    vec2 center = halfSize;

    vec3 frostedCol = vec3(0.0);
    if (inside < zR + scale && abs(u_refraction_dial) > 0.001) {
        const vec2 rookOffsets[8] = vec2[8](
            vec2(-0.4375, -0.1875),
            vec2(-0.3125,  0.3125),
            vec2(-0.1875, -0.4375),
            vec2(-0.0625,  0.0625),
            vec2( 0.0625, -0.3125),
            vec2( 0.1875,  0.4375),
            vec2( 0.3125, -0.0625),
            vec2( 0.4375,  0.1875)
        );
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 8; i++) {
            vec2 subDelta = rookOffsets[i] * scale;
            vec2 pSub = p + subDelta;
            float insideSub = max(inside - dot(subDelta, nEdge), 0.0);
            float dispSub = hausBevelDisp(insideSub, zR, u_ior, scale);
            vec2 refrSub = (-pSub * zoomFactor) - nOut * (dispSub * edgeAmount);
            vec2 chromaSub = -nOut * (refrSign * dispSub * 3.8 * scale * u_dispersion) - pSub * (zoomFactor * 0.08 * u_dispersion);
            vec2 baseSub = pSub + center + refrSub;
            acc += vec3(
                texture(u_backdrop, clamp((baseSub + chromaSub) / sz, 0.0, 1.0)).r,
                texture(u_backdrop, clamp(baseSub / sz, 0.0, 1.0)).g,
                texture(u_backdrop, clamp((baseSub - chromaSub) / sz, 0.0, 1.0)).b
            );
        }
        frostedCol = acc * 0.125;
    } else {
        float dispEdge = hausBevelDisp(inside, zR, u_ior, scale);
        vec2 refr = (-p * zoomFactor) - nOut * (dispEdge * edgeAmount);
        vec2 chroma = -nOut * (refrSign * dispEdge * 3.8 * scale * u_dispersion) - p * (zoomFactor * 0.08 * u_dispersion);
        frostedCol = vec3(
            texture(u_backdrop, clamp((p + center + refr + chroma) / sz, 0.0, 1.0)).r,
            texture(u_backdrop, clamp((p + center + refr) / sz, 0.0, 1.0)).g,
            texture(u_backdrop, clamp((p + center + refr - chroma) / sz, 0.0, 1.0)).b
        );
    }

    vec3 col = applySaturation(frostedCol, u_saturation);
    col = mix(col, u_tint_color.rgb, u_tint_opacity);

    vec2 lKey = vec2(0.7071, -0.7071);
    vec2 lFill = vec2(-0.7071, 0.7071);
    float aKey = clamp(dot(-nOut, lKey) + 0.35, 0.0, 1.0);
    float aFill = clamp(dot(-nOut, lFill) + 0.15, 0.0, 1.0) * 0.25;
    float edgeDist = inside / scale;
    float hairline = exp(-pow((edgeDist - 0.45) / 0.35, 2.0));
    float totalHl = hairline * (aKey * 0.42 + aFill * 0.15) * u_specular_dial;

    vec3 fin = col + (vec3(1.0) - col) * totalHl;
    if (u_native_rim > 0.5) {
        float rimLight = hausGlassRim(edgeDist, nEdge, aa / scale);
        fin = hausGlassRimComposite(col, rimLight, u_is_dark);
    }

    fin += (ign(gl_FragCoord.xy) - 0.5) / 255.0;
    fragColor = vec4(clamp(fin, 0.0, 1.0) * aaMask, aaMask);
}
