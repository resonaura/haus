/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

//! Direct3D 9 / 9Ex COM device creation, capability probing (SM 3.0 vs SM 2.0,
//! HW vs SW vertex processing), pipeline compilation, and `DEVICELOST` recovery.
//!
//! `d3d9.dll` is loaded strictly via `LoadLibraryW` so it never enters the PE
//! static import table.

use std::ffi::{CStr, c_void};

use anyhow::{Context as _, Result, bail};
use windows::Win32::Foundation::{FreeLibrary, HMODULE, HWND, RECT};
use windows::Win32::Graphics::Direct3D9::{
    D3D_SDK_VERSION, D3DADAPTER_DEFAULT, D3DADAPTER_IDENTIFIER9, D3DCAPS9, D3DCREATE_FPU_PRESERVE,
    D3DCREATE_HARDWARE_VERTEXPROCESSING, D3DCREATE_MULTITHREADED,
    D3DCREATE_SOFTWARE_VERTEXPROCESSING, D3DDEVTYPE_HAL, D3DFMT_A8R8G8B8, D3DFMT_INDEX16,
    D3DFMT_UNKNOWN, D3DMULTISAMPLE_NONE, D3DPOOL_DEFAULT, D3DPOOL_MANAGED,
    D3DPRESENT_INTERVAL_ONE, D3DPRESENT_PARAMETERS, D3DSWAPEFFECT_DISCARD, D3DUSAGE_DYNAMIC,
    D3DUSAGE_WRITEONLY, IDirect3D9, IDirect3D9Ex, IDirect3DDevice9, IDirect3DDevice9Ex,
    IDirect3DIndexBuffer9, IDirect3DVertexBuffer9,
};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::core::{HRESULT, Interface, PCSTR, w};

use super::asm::{PS_2_0, PS_3_0, VS_2_0};
use super::pipelines::D3d9Pipelines;

pub(crate) const D3DERR_DEVICELOST: HRESULT = HRESULT(0x8876_0868u32 as i32);
pub(crate) const D3DERR_DEVICENOTRESET: HRESULT = HRESULT(0x8876_0869u32 as i32);
pub(crate) const D3DERR_DEVICEREMOVED: HRESULT = HRESULT(0x8876_0870u32 as i32);
pub(crate) const D3DERR_DEVICEHUNG: HRESULT = HRESULT(0x8876_0874u32 as i32);

/// Maximum number of quads batched per dynamic VB upload (4 vertices / 6 indices each).
pub(crate) const MAX_BATCH_QUADS: usize = 2048;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct QuadVertex {
    pub(crate) unit: [f32; 4],
    pub(crate) bounds: [f32; 4],
    pub(crate) uv_rect: [f32; 4],
    pub(crate) color0: [f32; 4],
    pub(crate) radii: [f32; 4],
    pub(crate) extra0: [f32; 4],
    pub(crate) extra1: [f32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(crate) struct PathVertex {
    pub(crate) xy_st: [f32; 4],
    pub(crate) color: [f32; 4],
}

pub(crate) struct D3d9Library {
    module: HMODULE,
}

impl D3d9Library {
    fn load() -> Result<Self> {
        let module = unsafe { LoadLibraryW(w!("d3d9.dll")) }
            .context("LoadLibraryW(\"d3d9.dll\") failed")?;
        Ok(Self { module })
    }

    fn create_d3d9ex(&self) -> Option<IDirect3D9Ex> {
        type FnCreate9Ex = unsafe extern "system" fn(u32, *mut Option<IDirect3D9Ex>) -> HRESULT;
        let addr = unsafe { GetProcAddress(self.module, PCSTR(c"Direct3DCreate9Ex".as_ptr().cast())) }?;
        let func: FnCreate9Ex = unsafe { std::mem::transmute(addr) };
        let mut out: Option<IDirect3D9Ex> = None;
        let hr = unsafe { func(D3D_SDK_VERSION, &mut out) };
        if hr.is_ok() { out } else { None }
    }

    fn create_d3d9(&self) -> Result<IDirect3D9> {
        type FnCreate9 = unsafe extern "system" fn(u32) -> *mut c_void;
        let addr = unsafe { GetProcAddress(self.module, PCSTR(c"Direct3DCreate9".as_ptr().cast())) }
            .context("Direct3DCreate9 export missing from d3d9.dll")?;
        let func: FnCreate9 = unsafe { std::mem::transmute(addr) };
        let raw = unsafe { func(D3D_SDK_VERSION) };
        if raw.is_null() {
            bail!("Direct3DCreate9 returned null");
        }
        Ok(unsafe { IDirect3D9::from_raw(raw) })
    }
}

impl Drop for D3d9Library {
    fn drop(&mut self) {
        if !self.module.is_invalid() {
            unsafe {
                let _ = FreeLibrary(self.module);
            }
        }
    }
}

/// Live Direct3D 9 or 9Ex device + swap-chain parameters + compiled pipelines.
/// Field drop order ensures COM interfaces release before `_lib` unloads `d3d9.dll`.
pub(crate) struct D3d9Device {
    pub(crate) pipelines: D3d9Pipelines,
    pub(crate) quad_vb: IDirect3DVertexBuffer9,
    pub(crate) quad_ib: IDirect3DIndexBuffer9,
    pub(crate) device: IDirect3DDevice9,
    pub(crate) device_ex: Option<IDirect3DDevice9Ex>,
    d3d9: IDirect3D9,
    d3d9_ex: Option<IDirect3D9Ex>,
    pub(crate) hwnd: HWND,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) use_sm30: bool,
    pub(crate) supports_a8: bool,
    pub(crate) adapter_name: String,
    pub(crate) driver_name: String,
    _lib: D3d9Library,
}

impl D3d9Device {
    pub(crate) fn new(hwnd: HWND, width: u32, height: u32) -> Result<Self> {
        let lib = D3d9Library::load()?;
        let (d3d9_ex, d3d9) = if let Some(ex) = lib.create_d3d9ex() {
            let base: IDirect3D9 = ex.cast().context("cast IDirect3D9Ex -> IDirect3D9")?;
            (Some(ex), base)
        } else {
            let base = lib.create_d3d9()?;
            (None, base)
        };

        let mut caps = D3DCAPS9::default();
        unsafe { d3d9.GetDeviceCaps(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, &mut caps) }
            .context("IDirect3D9::GetDeviceCaps(HAL) failed")?;
        if caps.PixelShaderVersion < PS_2_0 {
            bail!(
                "GPU PixelShaderVersion {:#x} < ps_2_0; falling back to gpui_soft",
                caps.PixelShaderVersion
            );
        }

        let use_sm30 = caps.PixelShaderVersion >= PS_3_0
            && caps.MaxPixelShader30InstructionSlots >= 512
            && std::env::var("HAUS_D3D9_FORCE_SM20").as_deref() != Ok("1");
        let use_hw_vp = caps.VertexShaderVersion >= VS_2_0;
        let vp_flag = if use_hw_vp {
            D3DCREATE_HARDWARE_VERTEXPROCESSING
        } else {
            D3DCREATE_SOFTWARE_VERTEXPROCESSING
        };
        let flags = (vp_flag | D3DCREATE_MULTITHREADED | D3DCREATE_FPU_PRESERVE) as u32;

        let w = width.max(1);
        let h = height.max(1);
        let mut pp = make_present_params(hwnd, w, h);

        let (device_ex, device) = if let Some(ref ex) = d3d9_ex {
            let mut dev_ex: Option<IDirect3DDevice9Ex> = None;
            unsafe {
                ex.CreateDeviceEx(
                    D3DADAPTER_DEFAULT,
                    D3DDEVTYPE_HAL,
                    hwnd,
                    flags,
                    &mut pp,
                    std::ptr::null_mut(),
                    &mut dev_ex,
                )
            }
            .context("IDirect3D9Ex::CreateDeviceEx failed")?;
            let dev_ex = dev_ex.context("CreateDeviceEx returned null")?;
            let base: IDirect3DDevice9 = dev_ex.cast().context("cast IDirect3DDevice9Ex")?;
            (Some(dev_ex), base)
        } else {
            let mut dev: Option<IDirect3DDevice9> = None;
            unsafe {
                d3d9.CreateDevice(
                    D3DADAPTER_DEFAULT,
                    D3DDEVTYPE_HAL,
                    hwnd,
                    flags,
                    &mut pp,
                    &mut dev,
                )
            }
            .context("IDirect3D9::CreateDevice failed")?;
            (None, dev.context("CreateDevice returned null")?)
        };

        let mut ident = D3DADAPTER_IDENTIFIER9::default();
        let (adapter_name, driver_name) = if unsafe {
            d3d9.GetAdapterIdentifier(D3DADAPTER_DEFAULT, 0, &mut ident)
        }
        .is_ok()
        {
            (
                cstr_i8(&ident.Description),
                cstr_i8(&ident.Driver),
            )
        } else {
            ("Direct3D 9 HAL".to_string(), "d3d9.dll".to_string())
        };

        let supports_a8 = unsafe {
            d3d9.CheckDeviceFormat(
                D3DADAPTER_DEFAULT,
                D3DDEVTYPE_HAL,
                D3DFMT_A8R8G8B8,
                0,
                windows::Win32::Graphics::Direct3D9::D3DRTYPE_TEXTURE,
                windows::Win32::Graphics::Direct3D9::D3DFMT_A8,
            )
        }
        .is_ok();

        let pipelines = D3d9Pipelines::compile(&device, use_sm30)?;
        let (quad_vb, quad_ib) = create_quad_buffers(&device)?;

        log::info!(
            "gpui_d3d9 initialized: {} ({}) [D3D9Ex={}, SM={}, VP={}, A8={}]",
            adapter_name,
            driver_name,
            device_ex.is_some(),
            if use_sm30 { "3.0" } else { "2.0" },
            if use_hw_vp { "HW" } else { "SW" },
            supports_a8
        );

        Ok(Self {
            pipelines,
            quad_vb,
            quad_ib,
            device,
            device_ex,
            d3d9,
            d3d9_ex,
            hwnd,
            width: w,
            height: h,
            use_sm30,
            supports_a8,
            adapter_name,
            driver_name,
            _lib: lib,
        })
    }

    pub(crate) fn is_ex(&self) -> bool {
        self.device_ex.is_some()
    }

    /// Resizes the backbuffer & swaps out `D3DPOOL_DEFAULT` buffers cleanly.
    /// Caller must drop all `D3DPOOL_DEFAULT` resources (`quad_vb`, `targets`) first!
    pub(crate) fn recreate_default_buffers(&mut self) -> Result<()> {
        let (vb, ib) = create_quad_buffers(&self.device)?;
        self.quad_vb = vb;
        self.quad_ib = ib;
        Ok(())
    }

    pub(crate) fn reset_swapchain(&mut self, width: u32, height: u32) -> Result<()> {
        self.width = width.max(1);
        self.height = height.max(1);
        let mut pp = make_present_params(self.hwnd, self.width, self.height);
        if let Some(ref ex) = self.device_ex {
            unsafe { ex.ResetEx(&mut pp, std::ptr::null_mut()) }
                .context("IDirect3DDevice9Ex::ResetEx failed")?;
        } else {
            unsafe { self.device.Reset(&mut pp) }.context("IDirect3DDevice9::Reset failed")?;
        }
        Ok(())
    }

    pub(crate) fn check_device_ready(&self) -> DeviceReady {
        if let Some(ref ex) = self.device_ex {
            let hr = match unsafe { ex.CheckDeviceState(self.hwnd) } {
                Ok(()) => return DeviceReady::Ready,
                Err(e) => e.code(),
            };
            if hr == D3DERR_DEVICELOST || hr == D3DERR_DEVICEHUNG || hr == D3DERR_DEVICEREMOVED {
                DeviceReady::NeedsReset
            } else {
                DeviceReady::Ready
            }
        } else {
            let Err(err) = (unsafe { self.device.TestCooperativeLevel() }) else {
                return DeviceReady::Ready;
            };
            let hr = err.code();
            if hr == D3DERR_DEVICENOTRESET {
                DeviceReady::NeedsReset
            } else if hr == D3DERR_DEVICELOST {
                DeviceReady::LostWait
            } else {
                DeviceReady::NeedsReset
            }
        }
    }

    pub(crate) fn present(&self) -> std::result::Result<(), HRESULT> {
        let res = if let Some(ref ex) = self.device_ex {
            unsafe {
                ex.PresentEx(
                    std::ptr::null(),
                    std::ptr::null(),
                    HWND::default(),
                    std::ptr::null(),
                    0,
                )
            }
        } else {
            unsafe {
                self.device.Present(
                    std::ptr::null(),
                    std::ptr::null(),
                    HWND::default(),
                    std::ptr::null(),
                )
            }
        };
        res.map_err(|e| e.code())
    }

    pub(crate) fn set_scissor(&self, rect: RECT) {
        unsafe {
            let _ = self.device.SetScissorRect(&rect);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DeviceReady {
    Ready,
    LostWait,
    NeedsReset,
}

fn make_present_params(hwnd: HWND, width: u32, height: u32) -> D3DPRESENT_PARAMETERS {
    D3DPRESENT_PARAMETERS {
        BackBufferWidth: width.max(1),
        BackBufferHeight: height.max(1),
        BackBufferFormat: D3DFMT_A8R8G8B8,
        BackBufferCount: 1,
        MultiSampleType: D3DMULTISAMPLE_NONE,
        MultiSampleQuality: 0,
        SwapEffect: D3DSWAPEFFECT_DISCARD,
        hDeviceWindow: hwnd,
        Windowed: true.into(),
        EnableAutoDepthStencil: false.into(),
        AutoDepthStencilFormat: D3DFMT_UNKNOWN,
        Flags: 0,
        FullScreen_RefreshRateInHz: 0,
        PresentationInterval: D3DPRESENT_INTERVAL_ONE as u32,
    }
}

fn create_quad_buffers(
    device: &IDirect3DDevice9,
) -> Result<(IDirect3DVertexBuffer9, IDirect3DIndexBuffer9)> {
    let vb_bytes = (MAX_BATCH_QUADS * 4 * std::mem::size_of::<QuadVertex>()) as u32;
    let mut vb: Option<IDirect3DVertexBuffer9> = None;
    unsafe {
        device.CreateVertexBuffer(
            vb_bytes,
            (D3DUSAGE_DYNAMIC | D3DUSAGE_WRITEONLY) as u32,
            0,
            D3DPOOL_DEFAULT,
            &mut vb,
            std::ptr::null_mut(),
        )
    }
    .context("CreateVertexBuffer(quad_vb)")?;
    let vb = vb.context("quad_vb null")?;

    let ib_bytes = (MAX_BATCH_QUADS * 6 * std::mem::size_of::<u16>()) as u32;
    let mut ib: Option<IDirect3DIndexBuffer9> = None;
    unsafe {
        device.CreateIndexBuffer(
            ib_bytes,
            D3DUSAGE_WRITEONLY as u32,
            D3DFMT_INDEX16,
            D3DPOOL_MANAGED,
            &mut ib,
            std::ptr::null_mut(),
        )
    }
    .context("CreateIndexBuffer(quad_ib)")?;
    let ib = ib.context("quad_ib null")?;

    let mut ptr: *mut c_void = std::ptr::null_mut();
    unsafe { ib.Lock(0, ib_bytes, &mut ptr, 0) }.context("Lock quad_ib")?;
    let indices = unsafe { std::slice::from_raw_parts_mut(ptr.cast::<u16>(), MAX_BATCH_QUADS * 6) };
    for q in 0..MAX_BATCH_QUADS {
        let v = (q * 4) as u16;
        let base = q * 6;
        indices[base] = v;
        indices[base + 1] = v + 1;
        indices[base + 2] = v + 2;
        indices[base + 3] = v + 2;
        indices[base + 4] = v + 1;
        indices[base + 5] = v + 3;
    }
    unsafe { ib.Unlock() }.context("Unlock quad_ib")?;

    Ok((vb, ib))
}

fn cstr_i8(buf: &[i8]) -> String {
    unsafe { CStr::from_ptr(buf.as_ptr()) }
        .to_string_lossy()
        .trim()
        .to_string()
}
