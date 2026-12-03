/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { GPUI_SHADER_GLSL_PRELUDE } from './glsl-prelude.js';

export const PROBE_VERTEX_SHADER_GLSL = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
    gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`;

const PROBE_HEADER_GLSL = `#version 300 es
precision highp float;
precision highp int;

uniform vec2 u_logical_size;
uniform vec2 u_fb_size;
uniform float u_scale_factor;
uniform float u_time;
uniform vec4 u_corner_radii;
uniform vec4 u_params[4];
uniform vec4 u_colors[4];
uniform float u_probe_deterministic;
uniform int u_pass;
uniform float u_max_disp;
uniform float u_max_disp_range;
uniform float u_t_scale;
uniform vec4 u_center_over;

out vec4 outColor;

const float PROBE_BASE = 0.30;
const float PROBE_EPS = 0.05;
const float PROBE_UV_AMP = 0.08;

int g_probe_mode = 0;
vec2 g_base_uv = vec2(0.0);
vec2 g_uv_sum = vec2(0.0);
float g_uv_count = 0.0;

vec4 sample_backdrop(vec2 uv) {
    vec2 c_uv = clamp(uv, vec2(0.0), vec2(1.0));
    if (g_probe_mode == 0) {
        g_uv_sum += c_uv;
        g_uv_count += 1.0;
        return vec4(vec3(PROBE_BASE), 1.0);
    }
    if (g_probe_mode == 1) return vec4(PROBE_BASE + PROBE_EPS, PROBE_BASE, PROBE_BASE, 1.0);
    if (g_probe_mode == 2) return vec4(PROBE_BASE, PROBE_BASE + PROBE_EPS, PROBE_BASE, 1.0);
    if (g_probe_mode == 3) return vec4(PROBE_BASE, PROBE_BASE, PROBE_BASE + PROBE_EPS, 1.0);
    if (g_probe_mode == 4) return vec4(vec3(PROBE_BASE + PROBE_UV_AMP * (c_uv.x - g_base_uv.x)), 1.0);
    return vec4(vec3(PROBE_BASE + PROBE_UV_AMP * (c_uv.y - g_base_uv.y)), 1.0);
}
`;

const PROBE_FOOTER_GLSL = `
ShaderInput gpui_make_input(vec2 uv) {
    vec2 sz = max(u_logical_size, vec2(1.0));
    vec2 pos = uv * sz;
    vec2 half_size = sz * 0.5;
    ShaderInput inp;
    inp.position = pos;
    inp.size = sz;
    inp.uv = uv;
    inp.device_position = pos * u_scale_factor;
    inp.device_size = sz * u_scale_factor;
    inp.frag_coord = inp.device_position;
    inp.scale_factor = u_scale_factor;
    inp.time = u_time;
    inp.distance = sd_rounded_rect(pos - half_size, half_size, u_corner_radii);
    inp.corner_radii = u_corner_radii;
    inp.params = u_params;
    inp.colors = u_colors;
    return inp;
}

float gpui_edge_sample_coord(int idx, float extent) {
    const float EDGE_PX[8] = float[8](0.5, 1.0, 2.0, 3.5, 6.0, 9.0, 13.0, 20.0);
    float half_ext = max(extent * 0.5, 0.5);
    if (idx < 8) {
        return min(EDGE_PX[idx], half_ext) / max(extent, 1.0);
    }
    if (idx >= 24) {
        float from_end = min(EDGE_PX[31 - idx], half_ext);
        return clamp((extent - from_end) / max(extent, 1.0), 0.0, 1.0);
    }
    float t = (float(idx - 8) + 0.5) / 16.0;
    float low = min(20.0, half_ext);
    float high = max(low, extent - low);
    return clamp(mix(low, high, t) / max(extent, 1.0), 0.0, 1.0);
}

vec2 gpui_encode_u16(float value, float min_v, float max_v) {
    float norm = clamp((value - min_v) / max(max_v - min_v, 1e-6), 0.0, 1.0);
    float q = floor(norm * 65535.0 + 0.5);
    float hi = floor(q / 256.0);
    float lo = q - hi * 256.0;
    return vec2(hi / 255.0, lo / 255.0);
}

float gpui_mat3_row_major(mat3 m, int slot) {
    if (slot == 0) return m[0].x;
    if (slot == 1) return m[1].x;
    if (slot == 2) return m[2].x;
    if (slot == 3) return m[0].y;
    if (slot == 4) return m[1].y;
    if (slot == 5) return m[2].y;
    if (slot == 6) return m[0].z;
    if (slot == 7) return m[1].z;
    return m[2].z;
}

void gpui_eval_affine(
    ShaderInput inp,
    out vec4 y_mid,
    out mat3 jac,
    out float t_avg,
    out vec3 c_zero,
    out float alpha_over,
    out vec3 c_over_premul,
    out vec3 c_add
) {
    g_base_uv = inp.uv;
    g_uv_sum = vec2(0.0);
    g_uv_count = 0.0;
    g_probe_mode = 0;
    y_mid = shade(inp);

    g_probe_mode = 1;
    vec3 y_r = shade(inp).rgb;
    g_probe_mode = 2;
    vec3 y_g = shade(inp).rgb;
    g_probe_mode = 3;
    vec3 y_b = shade(inp).rgb;

    jac = mat3(
        (y_r - y_mid.rgb) / PROBE_EPS,
        (y_g - y_mid.rgb) / PROBE_EPS,
        (y_b - y_mid.rgb) / PROBE_EPS
    );
    vec3 row_sums = jac * vec3(1.0);
    t_avg = clamp((row_sums.r + row_sums.g + row_sums.b) / 3.0, 0.0, 4.0);
    c_zero = max(y_mid.rgb - jac * vec3(PROBE_BASE), vec3(0.0));
    float t_rel = clamp(t_avg / max(u_t_scale, 1.0), 0.0, 1.0);
    alpha_over = clamp(1.0 - t_rel, 0.0, 1.0);
    c_over_premul = min(c_zero, vec3(alpha_over));
    c_add = max(c_zero - vec3(alpha_over), vec3(0.0));
}

void gpui_eval_disp(
    ShaderInput inp,
    vec3 y_mid_rgb,
    mat3 jac,
    out vec3 dx_rgb,
    out vec3 dy_rgb
) {
    g_base_uv = inp.uv;
    g_probe_mode = 4;
    vec3 y_x = shade(inp).rgb;
    g_probe_mode = 5;
    vec3 y_y = shade(inp).rgb;

    float frob = sqrt(dot(jac[0], jac[0]) + dot(jac[1], jac[1]) + dot(jac[2], jac[2]));
    float det = determinant(jac);
    if (frob > 1e-4 && abs(det) > 1e-5 * frob * frob * frob) {
        mat3 inv_j = inverse(jac);
        dx_rgb = (inv_j * (y_x - y_mid_rgb)) * (u_logical_size.x / PROBE_UV_AMP);
        dy_rgb = (inv_j * (y_y - y_mid_rgb)) * (u_logical_size.y / PROBE_UV_AMP);
    } else if (g_uv_count > 0.5) {
        vec2 mean_disp = (g_uv_sum / g_uv_count - inp.uv) * u_logical_size;
        dx_rgb = vec3(mean_disp.x);
        dy_rgb = vec3(mean_disp.y);
    } else {
        dx_rgb = vec3(0.0);
        dy_rgb = vec3(0.0);
    }
}

vec4 gpui_encode_disp(vec2 d) {
    float span = max(u_max_disp, 0.001);
    float rx = (128.0 + clamp(d.x / span, -1.0, 1.0) * 127.0) / 255.0;
    float gy = (128.0 + clamp(d.y / span, -1.0, 1.0) * 127.0) / 255.0;
    return vec4(rx, gy, 0.5, 1.0);
}

void main() {
    if (u_pass == 6) {
        int slot = int(floor(gl_FragCoord.x));
        ShaderInput center_inp = gpui_make_input(vec2(0.5, 0.5));
        vec4 y_mid;
        mat3 jac;
        float t_avg;
        vec3 c_zero;
        float alpha_over;
        vec3 c_over_premul;
        vec3 c_add;
        gpui_eval_affine(center_inp, y_mid, jac, t_avg, c_zero, alpha_over, c_over_premul, c_add);

        if (slot < 9) {
            vec2 enc = gpui_encode_u16(gpui_mat3_row_major(jac, slot), -4.0, 4.0);
            outColor = vec4(enc, 0.0, 1.0);
        } else if (slot == 9) {
            outColor = vec4(clamp(c_over_premul, vec3(0.0), vec3(1.0)), alpha_over);
        } else if (slot == 10) {
            vec2 t_enc = gpui_encode_u16(t_avg, 0.0, 4.0);
            outColor = vec4(t_enc, clamp(y_mid.a, 0.0, 1.0), 1.0);
        } else if (slot == 11) {
            outColor = vec4(clamp(c_add, vec3(0.0), vec3(1.0)), 1.0);
        } else {
            outColor = vec4(0.0, 0.0, 0.0, 1.0);
        }
        return;
    }

    vec2 uv;
    if (u_pass == 0) {
        int ix = clamp(int(floor(gl_FragCoord.x)), 0, 31);
        int iy = clamp(int(floor(u_fb_size.y - gl_FragCoord.y)), 0, 31);
        uv = vec2(
            gpui_edge_sample_coord(ix, u_logical_size.x),
            gpui_edge_sample_coord(iy, u_logical_size.y)
        );
    } else {
        uv = vec2(gl_FragCoord.x / u_fb_size.x, 1.0 - gl_FragCoord.y / u_fb_size.y);
    }

    ShaderInput inp = gpui_make_input(uv);
    vec4 y_mid;
    mat3 jac;
    float t_avg;
    vec3 c_zero;
    float alpha_over;
    vec3 c_over_premul;
    vec3 c_add;
    gpui_eval_affine(inp, y_mid, jac, t_avg, c_zero, alpha_over, c_over_premul, c_add);

    if (y_mid.a <= 0.01) {
        if (u_pass == 0) outColor = vec4(0.0);
        else if (u_pass == 4) outColor = vec4(0.0);
        else if (u_pass == 5) outColor = vec4(0.0, 0.0, 0.0, 1.0);
        else outColor = vec4(128.0 / 255.0, 128.0 / 255.0, 0.5, 1.0);
        return;
    }

    if (u_pass == 4) {
        if (alpha_over <= 0.002) {
            outColor = vec4(0.0);
        } else {
            vec3 straight_rgb = clamp(c_over_premul / alpha_over, vec3(0.0), vec3(1.0));
            outColor = vec4(straight_rgb, alpha_over);
        }
        return;
    }

    if (u_pass == 5) {
        outColor = vec4(clamp(c_add, vec3(0.0), vec3(1.0)), 1.0);
        return;
    }

    vec3 dx_rgb;
    vec3 dy_rgb;
    gpui_eval_disp(inp, y_mid.rgb, jac, dx_rgb, dy_rgb);

    if (u_pass == 0) {
        float max_d = max(
            max(abs(dx_rgb.r), max(abs(dx_rgb.g), abs(dx_rgb.b))),
            max(abs(dy_rgb.r), max(abs(dy_rgb.g), abs(dy_rgb.b)))
        );
        float split_r = max(abs(dx_rgb.r - dx_rgb.g), abs(dy_rgb.r - dy_rgb.g));
        float split_b = max(abs(dx_rgb.b - dx_rgb.g), abs(dy_rgb.b - dy_rgb.g));
        float max_split = max(split_r, split_b);
        vec4 cur_over = vec4(c_over_premul, alpha_over);
        vec4 over_diff = abs(cur_over - u_center_over);
        float max_over_diff = max(max(over_diff.r, over_diff.g), max(over_diff.b, over_diff.a));
        float max_add = max(c_add.r, max(c_add.g, c_add.b));
        outColor = vec4(
            clamp(max_d / max(u_max_disp_range, 1.0), 0.0, 1.0),
            clamp(max_split / 32.0, 0.0, 1.0),
            clamp(max_over_diff, 0.0, 1.0),
            clamp(max_add, 0.0, 1.0)
        );
        return;
    }

    if (u_pass == 1) outColor = gpui_encode_disp(vec2(dx_rgb.g, dy_rgb.g));
    else if (u_pass == 2) outColor = gpui_encode_disp(vec2(dx_rgb.r, dy_rgb.r));
    else outColor = gpui_encode_disp(vec2(dx_rgb.b, dy_rgb.b));
}
`;

/**
 * Wraps a transpiled (or native GPUI-style `vec4 shade(ShaderInput)`) GLSL ES 3.00 body
 * in the WebGL2 probe harness used to compile any backdrop shader into an SVG `<filter>`.
 */
export function buildProbeFragmentShaderGlsl(shadeBodyGlsl: string): string {
  return `${PROBE_HEADER_GLSL}\n${GPUI_SHADER_GLSL_PRELUDE}\n${shadeBodyGlsl}\n${PROBE_FOOTER_GLSL}`;
}
