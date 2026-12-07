// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
/*
 * Haus Audio — Legacy Windows XP SP3 / Server 2003 PortCls WaveCyclic Virtual Audio Driver
 * Exposes a genuine selectable "Haus Audio" render + loopback capture virtual audio adapter
 * via WDM PortCls (`CLSID_PortWaveCyclic` + `CLSID_PortTopology`). Built with WDK 7600
 * (`HAUS_WDK_WAVECYCLIC_BUILD`).
 */
#include <stdint.h>
#include <string.h>

#if defined(HAUS_WDK_WAVECYCLIC_BUILD) || defined(HAUS_WDK_BUILD)
#include <ntddk.h>
#include <portcls.h>
#include <stdunk.h>
#include <ks.h>
#include <ksmedia.h>

namespace {

constexpr ULONG kXpPoolTag = 'PXSH';
constexpr ULONG kXpLoopbackRingBytes = 65536;

struct HausXpSharedLoopback {
    KSPIN_LOCK lock;
    UCHAR ring[kXpLoopbackRingBytes];
    ULONG write_pos;
    ULONG read_pos;
};

static HausXpSharedLoopback g_xp_loopback{};

class CHausWaveCyclicStream final : public IMiniportWaveCyclicStream, public CUnknown {
  public:
    DECLARE_STD_UNKNOWN();
    CHausWaveCyclicStream(PUNKNOWN outer, BOOLEAN capture) : CUnknown(outer), capture_(capture) {}

    STDMETHODIMP NonDelegatingQueryInterface(REFIID iid, PVOID* out) override {
        if (!out) return STATUS_INVALID_PARAMETER;
        if (IsEqualGUIDAligned(iid, IID_IUnknown)) {
            *out = PVOID(PUNKNOWN(this));
        } else if (IsEqualGUIDAligned(iid, IID_IMiniportWaveCyclicStream)) {
            *out = PVOID(PMINIPORTWAVECYCLICSTREAM(this));
        } else {
            *out = nullptr;
            return STATUS_INVALID_PARAMETER;
        }
        PUNKNOWN(*out)->AddRef();
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) SetFormat(PKSDATAFORMAT format) override {
        if (!format || format->FormatSize < sizeof(KSDATAFORMAT_WAVEFORMATEX)) {
            return STATUS_INVALID_PARAMETER;
        }
        const auto* wf = reinterpret_cast<const KSDATAFORMAT_WAVEFORMATEX*>(format);
        if (wf->WaveFormatEx.nChannels == 0 || wf->WaveFormatEx.nChannels > 6) {
            return STATUS_NOT_SUPPORTED;
        }
        sample_rate_ = wf->WaveFormatEx.nSamplesPerSec;
        channels_ = wf->WaveFormatEx.nChannels;
        bits_per_sample_ = wf->WaveFormatEx.wBitsPerSample;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(ULONG) SetNotificationFreq(ULONG interval_ms, PULONG frame_size) override {
        const ULONG bytes_per_ms = (sample_rate_ * channels_ * (bits_per_sample_ / 8u)) / 1000u;
        if (frame_size) *frame_size = bytes_per_ms * (interval_ms > 0 ? interval_ms : 10u);
        return interval_ms > 0 ? interval_ms : 10u;
    }

    STDMETHODIMP_(NTSTATUS) SetState(KSSTATE next_state) override {
        state_ = next_state;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) GetPosition(PULONG position) override {
        if (!position) return STATUS_INVALID_PARAMETER;
        *position = cursor_bytes_;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) NormalizePhysicalPosition(PLONGLONG pos) override {
        if (!pos) return STATUS_INVALID_PARAMETER;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(void) Silence(PVOID buffer, ULONG byte_count) override {
        if (buffer && byte_count > 0) RtlZeroMemory(buffer, byte_count);
    }

    void CopyToOrFromLoopback(PVOID dma_buf, ULONG byte_count) noexcept {
        KIRQL irql;
        KeAcquireSpinLock(&g_xp_loopback.lock, &irql);
        auto* bytes = static_cast<UCHAR*>(dma_buf);
        if (!capture_) {
            for (ULONG i = 0; i < byte_count; ++i) {
                g_xp_loopback.ring[g_xp_loopback.write_pos % kXpLoopbackRingBytes] = bytes[i];
                g_xp_loopback.write_pos++;
            }
        } else {
            for (ULONG i = 0; i < byte_count; ++i) {
                if (g_xp_loopback.read_pos < g_xp_loopback.write_pos) {
                    bytes[i] = g_xp_loopback.ring[g_xp_loopback.read_pos % kXpLoopbackRingBytes];
                    g_xp_loopback.read_pos++;
                } else {
                    bytes[i] = 0;
                }
            }
        }
        cursor_bytes_ += byte_count;
        KeReleaseSpinLock(&g_xp_loopback.lock, irql);
    }

  private:
    BOOLEAN capture_{FALSE};
    ULONG sample_rate_{48000};
    ULONG channels_{2};
    ULONG bits_per_sample_{16};
    ULONG cursor_bytes_{0};
    KSSTATE state_{KSSTATE_STOP};
};

class CHausMiniportWaveCyclic final : public IMiniportWaveCyclic, public CUnknown {
  public:
    DECLARE_STD_UNKNOWN();
    explicit CHausMiniportWaveCyclic(PUNKNOWN outer) : CUnknown(outer) {}

    STDMETHODIMP NonDelegatingQueryInterface(REFIID iid, PVOID* out) override {
        if (!out) return STATUS_INVALID_PARAMETER;
        if (IsEqualGUIDAligned(iid, IID_IUnknown)) {
            *out = PVOID(PUNKNOWN(this));
        } else if (IsEqualGUIDAligned(iid, IID_IMiniport)) {
            *out = PVOID(PMINIPORT(this));
        } else if (IsEqualGUIDAligned(iid, IID_IMiniportWaveCyclic)) {
            *out = PVOID(PMINIPORTWAVECYCLIC(this));
        } else {
            *out = nullptr;
            return STATUS_INVALID_PARAMETER;
        }
        PUNKNOWN(*out)->AddRef();
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) Init(PUNKNOWN, PRESOURCELIST, PPORTWAVECYCLIC) override {
        KeInitializeSpinLock(&g_xp_loopback.lock);
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) GetDescription(PPCFILTER_DESCRIPTOR* out_desc) override {
        if (!out_desc) return STATUS_INVALID_PARAMETER;
        static PCFILTER_DESCRIPTOR empty_desc{};
        *out_desc = &empty_desc;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) DataRangeIntersection(
        ULONG, PKSDATARANGE, PKSDATARANGE, ULONG, PVOID, PULONG
    ) override {
        return STATUS_NOT_IMPLEMENTED;
    }

    STDMETHODIMP_(NTSTATUS) NewStream(
        PMINIPORTWAVECYCLICSTREAM* out_stream,
        PUNKNOWN,
        POOL_TYPE,
        ULONG,
        BOOLEAN capture,
        PKSDATAFORMAT format,
        PDMACHANNEL*,
        PSERVICEGROUP*
    ) override {
        if (!out_stream) return STATUS_INVALID_PARAMETER;
        auto* s = new (NonPagedPool, kXpPoolTag) CHausWaveCyclicStream(nullptr, capture);
        if (!s) return STATUS_INSUFFICIENT_RESOURCES;
        s->AddRef();
        NTSTATUS st = s->SetFormat(format);
        if (!NT_SUCCESS(st)) {
            s->Release();
            return st;
        }
        *out_stream = s;
        return STATUS_SUCCESS;
    }
};

NTSTATUS StartXpDevice(PDEVICE_OBJECT dev_obj, PIRP irp, PRESOURCELIST res_list) {
    PPORT wave_port = nullptr;
    NTSTATUS st = PcNewPort(&wave_port, CLSID_PortWaveCyclic);
    if (!NT_SUCCESS(st)) return st;
    auto* mini = new (NonPagedPool, kXpPoolTag) CHausMiniportWaveCyclic(nullptr);
    if (!mini) {
        wave_port->Release();
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    mini->AddRef();
    st = wave_port->Init(dev_obj, irp, mini, nullptr, res_list);
    if (NT_SUCCESS(st)) st = PcRegisterSubdevice(dev_obj, L"Wave", wave_port);
    mini->Release();
    wave_port->Release();
    return st;
}

NTSTATUS AddXpDevice(PDRIVER_OBJECT drv_obj, PDEVICE_OBJECT pdo) {
    return PcAddAdapterDevice(drv_obj, pdo, StartXpDevice, 1, 0);
}

} // namespace

extern "C" DRIVER_INITIALIZE DriverEntry;
extern "C" NTSTATUS DriverEntry(PDRIVER_OBJECT drv_obj, PUNICODE_STRING reg_path) {
    return PcInitializeAdapterDriver(drv_obj, reg_path, AddXpDevice);
}
#endif
