// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
// Canonical Direct3D 9 HLSL (vs_2_0/vs_3_0 & ps_2_0/ps_3_0) for GPUI core primitives,
// Dual-Kawase blur, and 2-pass LCD ClearType subpixel glyph blending.

float4 u_viewport_xform : register(c0); // (2/W, -2/H, -1 - 1/W, 1 + 1/H) [exact D3D9 half-pixel shift]
float4 u_pass_c0 : register(c0);
float4 u_pass_c1 : register(c1);
sampler2D s_tex0 : register(s0);

struct VsQuadIn {
    float4 unit : POSITION0;
    float4 bounds : TEXCOORD0;
    float4 uv_rect : TEXCOORD1;
    float4 color0 : COLOR0;
    float4 radii : TEXCOORD2;
    float4 extra0 : TEXCOORD3;
    float4 extra1 : TEXCOORD4;
};

struct VsQuadOut {
    float4 pos : POSITION;
    float4 uv_px : TEXCOORD0;
    float4 tex_sz : TEXCOORD1;
    float4 color0 : TEXCOORD2;
    float4 bounds : TEXCOORD3;
    float4 radii : TEXCOORD4;
    float4 extra0 : TEXCOORD5;
    float4 extra1 : TEXCOORD6;
};

VsQuadOut vs_quad(VsQuadIn i) {
    VsQuadOut o;
    float2 px = i.bounds.xy + i.unit.xy * i.bounds.zw;
    o.pos = float4(px * u_viewport_xform.xy + u_viewport_xform.zw, 0.0, 1.0);
    o.uv_px = float4(i.unit.xy, px);
    o.tex_sz = float4(i.uv_rect.xy + i.unit.xy * i.uv_rect.zw, i.bounds.zw);
    o.color0 = i.color0;
    o.bounds = i.bounds;
    o.radii = i.radii;
    o.extra0 = i.extra0;
    o.extra1 = i.extra1;
    return o;
}

float sd_rounded_rect(float2 p, float2 half_sz, float4 radii) {
    float2 tb = (p.y >= 0.0) ? radii.wz : radii.xy;
    float r = min((p.x >= 0.0) ? tb.y : tb.x, min(half_sz.x, half_sz.y));
    float2 q = abs(p) - half_sz + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float4 ps_quad_solid(VsQuadOut i) : COLOR0 {
    float2 p = (i.uv_px.xy - 0.5) * i.tex_sz.zw;
    float sdf = sd_rounded_rect(p, i.tex_sz.zw * 0.5, i.radii);
    float outer_cov = saturate(0.5 - sdf);
    float bw = max(max(i.extra0.x, i.extra0.z), max(i.extra0.y, i.extra0.w));
    float border_cov = (bw > 1e-4) ? saturate(0.5 + sdf + bw) : 0.0;
    float ba = i.extra1.a * border_cov;
    float3 rgb = lerp(i.color0.rgb, i.extra1.rgb, ba);
    float a = saturate((i.color0.a * (1.0 - ba) + ba) * outer_cov);
    return float4(rgb, a);
}

float4 ps_mono_sprite(VsQuadOut i) : COLOR0 {
    float cov = tex2D(s_tex0, i.tex_sz.xy).a;
    return float4(i.color0.rgb, saturate(i.color0.a * cov));
}

// 2-pass LCD ClearType subpixel blend without D3D11 dual-source blending:
// Pass 1: D3DBLEND_ZERO, D3DBLEND_INVSRCCOLOR -> dst *= (1 - mask * alpha)
float4 ps_subpixel_p1(VsQuadOut i) : COLOR0 {
    float3 mask = tex2D(s_tex0, i.tex_sz.xy).rgb;
    return float4(saturate(mask * i.color0.a), 1.0);
}

// Pass 2: D3DBLEND_ONE, D3DBLEND_ONE -> dst += src * mask * alpha
float4 ps_subpixel_p2(VsQuadOut i) : COLOR0 {
    float3 mask = tex2D(s_tex0, i.tex_sz.xy).rgb;
    return float4(saturate(i.color0.rgb * mask * i.color0.a), 0.0);
}

float4 ps_kawase_down(VsQuadOut i) : COLOR0 {
    float2 uv = i.tex_sz.xy;
    float2 d = u_pass_c0.xy;
    float4 acc = tex2D(s_tex0, uv) * 4.0;
    acc += tex2D(s_tex0, uv - d);
    acc += tex2D(s_tex0, uv + d);
    acc += tex2D(s_tex0, uv + float2(d.x, -d.y));
    acc += tex2D(s_tex0, uv + float2(-d.x, d.y));
    return acc * 0.125;
}

float4 ps_kawase_up(VsQuadOut i) : COLOR0 {
    float2 uv = i.tex_sz.xy;
    float2 d = u_pass_c0.xy;
    float2 d2 = u_pass_c0.zw;
    float4 acc = (tex2D(s_tex0, uv - d) + tex2D(s_tex0, uv + d)
        + tex2D(s_tex0, uv + float2(d.x, -d.y)) + tex2D(s_tex0, uv + float2(-d.x, d.y))) * 2.0;
    acc += tex2D(s_tex0, uv + float2(d2.x, 0.0)) + tex2D(s_tex0, uv - float2(d2.x, 0.0));
    acc += tex2D(s_tex0, uv + float2(0.0, d2.y)) + tex2D(s_tex0, uv - float2(0.0, d2.y));
    return acc / 12.0;
}
