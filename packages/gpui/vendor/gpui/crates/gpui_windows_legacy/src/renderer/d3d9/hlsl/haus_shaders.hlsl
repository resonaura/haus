// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
// Canonical Direct3D 9 HLSL reference for all 4 Haus Liquid Glass shaders:
//   - haus.liquid-glass.v1 (ps_3_0 8-Rooks + adaptive ps_2_0 <= 64 ALU)
//   - haus.gradient.v1     (4-stop linear/radial + Oklab)
//   - haus.glass-rim.v1    (dual-band rim + vibrancy + CPU-evaluated 7 light motions)
//   - haus.progressive-blur.v1 (3-tier smoothstep ramp)

float4 u_p0 : register(c0);
float4 u_p1 : register(c1);
float4 u_p2 : register(c2);
float4 u_p3 : register(c3);
float4 u_col0 : register(c4);
float4 u_col1 : register(c5);
float4 u_col2 : register(c6);
float4 u_col3 : register(c7);
float4 u_bounds : register(c8);
float4 u_metrics : register(c9);      // (log_w, log_h, scale_factor, opacity)
float4 u_radii : register(c10);       // (tl, tr, br, bl)
float4 u_backdrop_rect : register(c11); // (u0, v0, uw, vh)
float4 u_extra0 : register(c12);
float4 u_extra1 : register(c13);
sampler2D s_backdrop : register(s0);

struct PsIn {
    float4 uv_px : TEXCOORD0;
    float4 tex_sz : TEXCOORD1;
};

float4 ps_progressive_blur(PsIn i) : COLOR0 {
    float coord = lerp(i.uv_px.y, 1.0 - i.uv_px.y, u_p0.y);
    float u = saturate((coord - u_p0.x) * u_p0.w);
    float strength = u * u * (3.0 - 2.0 * u);
    float2 buv = u_backdrop_rect.xy + saturate(i.uv_px.xy) * u_backdrop_rect.zw;
    float3 blurred = tex2D(s_backdrop, buv).rgb;
    return float4(blurred, saturate(strength * u_metrics.w));
}

float4 ps_liquid_glass_sm20(PsIn i) : COLOR0 {
    float2 half_sz = u_metrics.xy * 0.5;
    float2 p = (i.uv_px.xy - 0.5) * u_metrics.xy;
    float r = max(min(abs(u_p0.x), min(half_sz.x, half_sz.y)), 1e-4);
    float2 q = abs(p) - half_sz + r;
    float2 pos_q = max(q, 0.0);
    float len_q = length(pos_q);
    float sdf = len_q + min(max(q.x, q.y), 0.0) - r;
    float inside = -sdf;
    float2 n_dir = (len_q > 1e-4) ? (pos_q / len_q) : ((q.x > q.y) ? float2(1, 0) : float2(0, 1));
    float2 n_out = n_dir * float2((p.x >= 0.0) ? 1.0 : -1.0, (p.y >= 0.0) ? 1.0 : -1.0);

    float u = saturate(1.0 - inside * u_p3.y);
    float disp = u * u * (3.0 - 2.0 * u) * saturate(inside * 0.35714287) * u_extra1.x;
    float2 base_px = p + half_sz - p * u_extra0.y - n_out * (disp * u_extra0.x);
    float2 chroma_px = -n_out * (disp * 3.8 * u_p1.x * u_extra0.z);

    float2 uv_r = u_backdrop_rect.xy + saturate((base_px + chroma_px) * u_p3.zw) * u_backdrop_rect.zw;
    float2 uv_g = u_backdrop_rect.xy + saturate(base_px * u_p3.zw) * u_backdrop_rect.zw;
    float2 uv_b = u_backdrop_rect.xy + saturate((base_px - chroma_px) * u_p3.zw) * u_backdrop_rect.zw;
    float3 col = float3(tex2D(s_backdrop, uv_r).r, tex2D(s_backdrop, uv_g).g, tex2D(s_backdrop, uv_b).b);

    float luma = dot(col, float3(0.2126, 0.7152, 0.0722));
    col = lerp(luma.xxx, col, u_p1.y);
    col = lerp(col, u_col0.rgb, u_p2.z);

    float rim_ang = saturate((abs(n_out.y) - 0.0472519) * 1.0495956);
    float rim = rim_ang * saturate(1.0 - inside) * 0.5;
    col = lerp(col, saturate(col + 0.25), rim);
    float alpha = saturate(0.5 - sdf * u_extra1.w) * u_metrics.w;
    return float4(col, alpha);
}
