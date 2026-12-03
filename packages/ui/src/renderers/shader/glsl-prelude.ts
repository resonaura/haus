/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

/**
 * GLSL ES 3.00 mirror of `gpui/crates/gpui/src/shader/prelude.wgsl` API helpers.
 * Expects `sample_backdrop(vec2 uv)` and `u_probe_deterministic` to be declared by the host harness.
 */
export const GPUI_SHADER_GLSL_PRELUDE = `
struct ShaderInput {
    vec2 position;
    vec2 size;
    vec2 uv;
    vec2 device_position;
    vec2 device_size;
    vec2 frag_coord;
    float scale_factor;
    float time;
    float distance;
    vec4 corner_radii;
    vec4 params[4];
    vec4 colors[4];
};

float gpui_saturate(float x) { return clamp(x, 0.0, 1.0); }
vec2 gpui_saturate(vec2 x) { return clamp(x, vec2(0.0), vec2(1.0)); }
vec3 gpui_saturate(vec3 x) { return clamp(x, vec3(0.0), vec3(1.0)); }
vec4 gpui_saturate(vec4 x) { return clamp(x, vec4(0.0), vec4(1.0)); }

float gpui_select(float f, float t, bool c) { return c ? t : f; }
int gpui_select(int f, int t, bool c) { return c ? t : f; }
uint gpui_select(uint f, uint t, bool c) { return c ? t : f; }
vec2 gpui_select(vec2 f, vec2 t, bool c) { return c ? t : f; }
vec3 gpui_select(vec3 f, vec3 t, bool c) { return c ? t : f; }
vec4 gpui_select(vec4 f, vec4 t, bool c) { return c ? t : f; }
vec2 gpui_select(vec2 f, vec2 t, bvec2 c) { return vec2(c.x ? t.x : f.x, c.y ? t.y : f.y); }
vec3 gpui_select(vec3 f, vec3 t, bvec3 c) { return vec3(c.x ? t.x : f.x, c.y ? t.y : f.y, c.z ? t.z : f.z); }
vec4 gpui_select(vec4 f, vec4 t, bvec4 c) { return vec4(c.x ? t.x : f.x, c.y ? t.y : f.y, c.z ? t.z : f.z, c.w ? t.w : f.w); }

float sd_rounded_rect(vec2 p, vec2 half_size, vec4 radii) {
    float radius = gpui_select(radii.z, radii.y, p.y < 0.0);
    if (p.x < 0.0) { radius = gpui_select(radii.w, radii.x, p.y < 0.0); }
    vec2 corner = abs(p) - half_size + vec2(radius);
    return length(max(corner, vec2(0.0))) + min(max(corner.x, corner.y), 0.0) - radius;
}

float coverage(float d, float sf) { return gpui_saturate(0.5 - d * sf); }

vec2 rotate(vec2 v, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec2(c * v.x + s * v.y, c * v.y - s * v.x);
}

uint hash_u32(uint x) {
    uint h = x * 747796405u + 2891336453u;
    h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
    return (h >> 22u) ^ h;
}

uint hash2d_u32(ivec2 cell) {
    return hash_u32(uint(cell.x) + uint(cell.y) * 0x9e3779b9u);
}

float hash2d(ivec2 cell) { return float(hash2d_u32(cell) >> 8u) / 16777216.0; }

vec2 hash2d_vec(ivec2 cell) {
    uint h = hash2d_u32(cell);
    uint g = hash_u32(h + 0x632be5abu);
    return vec2(float(h >> 8u), float(g >> 8u)) / 16777216.0;
}

float gpui_cell_hash(ivec2 cell) {
    vec2 p = fract(vec2(cell) * vec2(0.1618034, 0.2718282));
    p += dot(p, p.yx + vec2(41.31, 17.47));
    return fract(p.x * p.y * 95.4307);
}

vec2 gpui_quintic(vec2 t) { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }

float value_noise(vec2 p) {
    ivec2 cell = ivec2(floor(p));
    vec2 f = gpui_quintic(fract(p));
    float a = gpui_cell_hash(cell);
    float b = gpui_cell_hash(cell + ivec2(1, 0));
    float c = gpui_cell_hash(cell + ivec2(0, 1));
    float d = gpui_cell_hash(cell + ivec2(1, 1));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float gpui_gradient(ivec2 cell, vec2 offset) {
    uint h = uint(gpui_cell_hash(cell) * 16.0);
    float x = gpui_select(-1.0, 1.0, (h & 1u) != 0u);
    float y = gpui_select(-1.0, 1.0, (h & 2u) != 0u);
    vec2 axis = gpui_select(vec2(x, 0.0), vec2(0.0, y), (h & 8u) != 0u);
    vec2 grad = gpui_select(axis, vec2(x, y) * 0.70710678, (h & 4u) != 0u);
    return dot(grad, offset);
}

float gradient_noise(vec2 p) {
    ivec2 cell = ivec2(floor(p));
    vec2 local = fract(p);
    vec2 f = gpui_quintic(local);
    float a = gpui_gradient(cell, local);
    float b = gpui_gradient(cell + ivec2(1, 0), local - vec2(1.0, 0.0));
    float c = gpui_gradient(cell + ivec2(0, 1), local - vec2(0.0, 1.0));
    float d = gpui_gradient(cell + ivec2(1, 1), local - vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y) * 1.4142;
}

float fbm(vec2 p, int octaves) {
    float total = 0.0;
    float amplitude = 0.5;
    vec2 point = p;
    float weight = 0.0;
    for (int octave = 0; octave < octaves; octave++) {
        total += gradient_noise(point) * amplitude;
        weight += amplitude;
        point = rotate(point, 0.6435) * 2.03 + vec2(17.13, -9.71);
        amplitude *= 0.5;
    }
    return total / max(weight, 1e-4);
}

float bayer(uvec2 cell, uint bits) {
    uint depth = clamp(bits, 1u, 4u);
    uint rank = 0u;
    for (uint bit = 0u; bit < depth; bit++) {
        uint x = (cell.x >> bit) & 1u;
        uint y = (cell.y >> bit) & 1u;
        rank = rank * 4u + 2u * (x ^ y) + y;
    }
    float side = float(1u << depth);
    return (float(rank) + 0.5) / (side * side);
}

float interleaved_noise(vec2 frag_coord) {
    if (u_probe_deterministic > 0.5) { return 0.5; }
    return fract(52.9829189 * fract(dot(floor(frag_coord), vec2(0.06711056, 0.00583715))));
}

vec3 dither(vec3 rgb, vec2 frag_coord) {
    if (u_probe_deterministic > 0.5) { return rgb; }
    float a = interleaved_noise(frag_coord);
    float b = interleaved_noise(frag_coord + vec2(113.0, 71.0));
    return rgb + vec3((a + b - 1.0) / 255.0);
}

vec3 srgb_to_linear(vec3 srgb) {
    vec3 low = srgb / 12.92;
    vec3 high = pow((srgb + vec3(0.055)) / 1.055, vec3(2.4));
    return gpui_select(high, low, lessThanEqual(srgb, vec3(0.04045)));
}

vec3 linear_to_srgb(vec3 lin) {
    vec3 clamped = max(lin, vec3(0.0));
    vec3 low = clamped * 12.92;
    vec3 high = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - vec3(0.055);
    return gpui_select(high, low, lessThanEqual(clamped, vec3(0.0031308)));
}

vec3 linear_to_oklab(vec3 c) {
    float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
    float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
    float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
    vec3 lms = pow(max(vec3(l, m, s), vec3(0.0)), vec3(1.0 / 3.0));
    return vec3(
        0.2104542553 * lms.x + 0.7936177850 * lms.y - 0.0040720468 * lms.z,
        1.9779984951 * lms.x - 2.4285922050 * lms.y + 0.4505937099 * lms.z,
        0.0259040371 * lms.x + 0.7827717662 * lms.y - 0.8086757660 * lms.z
    );
}

vec3 oklab_to_linear(vec3 c) {
    float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
    float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
    float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
    vec3 lms = vec3(l, m, s);
    vec3 cubed = lms * lms * lms;
    return vec3(
        4.0767416621 * cubed.x - 3.3077115913 * cubed.y + 0.2309699292 * cubed.z,
        -1.2684380046 * cubed.x + 2.6097574011 * cubed.y - 0.3413193965 * cubed.z,
        -0.0041960863 * cubed.x - 0.7034186147 * cubed.y + 1.7076147010 * cubed.z
    );
}

vec3 mix_oklab(vec3 a, vec3 b, float t) {
    return linear_to_srgb(oklab_to_linear(mix(linear_to_oklab(srgb_to_linear(a)), linear_to_oklab(srgb_to_linear(b)), t)));
}
`.trim();
