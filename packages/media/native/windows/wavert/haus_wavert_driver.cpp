// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
/*
 * Haus Audio — Windows PortCls WaveRT Miniport Driver (DriverEntry, AddDevice, StartDevice,
 * WaveRT Render & Topology Miniports, Cyclic Notification Stream, PnP Lifecycle).
 * Targets: Windows Vista, 7, 8, 8.1, 10, 11 (x86 / AMD64 / ARM64).
 * Compiled with Microsoft WDK (`HAUS_WDK_BUILD`) for EV/WHQL signing (Secure Boot preserved).
 */
#include "haus_wavert.hpp"
#include <stddef.h>

#ifdef HAUS_WDK_BUILD
#include <ntddk.h>
#include <portcls.h>
#include <stdunk.h>
#include <ks.h>
#include <ksmedia.h>

namespace {

constexpr ULONG kHausPoolTag = 'SUAH';

template <typename T>
constexpr T km_min(T a, T b) noexcept { return a < b ? a : b; }

template <typename T>
constexpr T km_max(T a, T b) noexcept { return a > b ? a : b; }

inline NTSTATUS assign_qi(PVOID ptr, PVOID* out) noexcept {
    *out = ptr;
    PUNKNOWN(ptr)->AddRef();
    return STATUS_SUCCESS;
}

class CHausWaveRtStream final : public IMiniportWaveRTStreamNotification, public CUnknown {
  public:
    DECLARE_STD_UNKNOWN();

    explicit CHausWaveRtStream(PUNKNOWN outer) : CUnknown(outer) {}

    STDMETHODIMP NonDelegatingQueryInterface(REFIID iid, PVOID* out) override {
        if (!out) return STATUS_INVALID_PARAMETER;
        if (IsEqualGUIDAligned(iid, IID_IUnknown)) return assign_qi(PUNKNOWN(this), out);
        if (IsEqualGUIDAligned(iid, IID_IMiniportWaveRTStream)) return assign_qi(PMINIPORTWAVERTSTREAM(this), out);
        if (IsEqualGUIDAligned(iid, IID_IMiniportWaveRTStreamNotification))
            return assign_qi(PMINIPORTWAVERTSTREAMNOTIFICATION(this), out);
        *out = nullptr;
        return STATUS_INVALID_PARAMETER;
    }

    ~CHausWaveRtStream() override {
        if (section_view_) {
            ZwUnmapViewOfSection(ZwCurrentProcess(), section_view_);
            section_view_ = nullptr;
        }
        if (section_handle_) {
            ZwClose(section_handle_);
            section_handle_ = nullptr;
        }
    }

    NTSTATUS Init(ULONG channels, ULONG sample_rate, ULONG bits_per_sample) {
        channels_ = km_min<ULONG>(channels, haus::win::wavert::kMaxSupportedChannels);
        sample_rate_ = sample_rate;
        bits_per_sample_ = bits_per_sample;
        KeQueryPerformanceCounter(&qpc_freq_);
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) AllocateAudioBuffer(
        ULONG requested_bytes,
        PMDL* out_mdl,
        ULONG* out_size,
        ULONG* out_offset,
        MEMORY_CACHING_TYPE* out_cache_type
    ) override {
        return AllocateBufferWithNotification(
            1, requested_bytes, out_mdl, out_size, out_offset, out_cache_type
        );
    }

    STDMETHODIMP_(NTSTATUS) AllocateBufferWithNotification(
        ULONG notification_count,
        ULONG requested_bytes,
        PMDL* out_mdl,
        ULONG* out_size,
        ULONG* out_offset,
        MEMORY_CACHING_TYPE* out_cache_type
    ) override {
        if (!out_mdl || !out_size || !out_offset || !out_cache_type) return STATUS_INVALID_PARAMETER;
        const ULONG size = km_max<ULONG>(requested_bytes, PAGE_SIZE * 4);
        PHYSICAL_ADDRESS low{};
        PHYSICAL_ADDRESS high{};
        high.QuadPart = -1;
        PHYSICAL_ADDRESS skip{};
        PMDL mdl = MmAllocatePagesForMdlEx(low, high, skip, size, MmCached, MM_ALLOCATE_FULLY_REQUIRED);
        if (!mdl) return STATUS_INSUFFICIENT_RESOURCES;
        *out_mdl = mdl;
        *out_size = size;
        *out_offset = 0;
        *out_cache_type = MmCached;
        ring_bytes_ = size;
        notify_count_ = km_max<ULONG>(1, notification_count);
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(void) FreeAudioBuffer(PMDL mdl, ULONG) override {
        if (mdl) MmFreePagesFromMdl(mdl);
    }

    STDMETHODIMP_(void) FreeBufferWithNotification(PMDL mdl, ULONG size) override {
        FreeAudioBuffer(mdl, size);
    }

    STDMETHODIMP_(NTSTATUS) RegisterNotificationEvent(PKEVENT evt) override {
        if (!evt) return STATUS_INVALID_PARAMETER;
        notify_event_ = evt;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) UnregisterNotificationEvent(PKEVENT evt) override {
        if (notify_event_ == evt) notify_event_ = nullptr;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(void) GetHWLatency(PKSRTAUDIO_HWLATENCY latency) override {
        if (!latency) return;
        latency->FifoSize = 0;
        latency->ChipsetDelay = 0;
        latency->CodecDelay = 0;
    }

    STDMETHODIMP_(NTSTATUS) GetPositionRegister(PKSRTAUDIO_HWREGISTER reg) override {
        if (!reg) return STATUS_INVALID_PARAMETER;
        return STATUS_NOT_SUPPORTED;
    }

    STDMETHODIMP_(NTSTATUS) GetClockRegister(PKSRTAUDIO_HWREGISTER reg) override {
        if (!reg) return STATUS_INVALID_PARAMETER;
        return STATUS_NOT_SUPPORTED;
    }

    STDMETHODIMP_(NTSTATUS) SetState(KSSTATE next_state) override {
        if (next_state == KSSTATE_RUN && state_ != KSSTATE_RUN) {
            start_qpc_ = KeQueryPerformanceCounter(nullptr);
            base_cursor_bytes_ = write_cursor_bytes_;
        } else if (state_ == KSSTATE_RUN && next_state != KSSTATE_RUN) {
            write_cursor_bytes_ = ComputeStreamCursorBytes();
        }
        state_ = next_state;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) GetPosition(PKSAUDIO_POSITION pos) override {
        if (!pos || ring_bytes_ == 0) return STATUS_INVALID_PARAMETER;
        const ULONGLONG cursor = ComputeStreamCursorBytes();
        pos->PlayOffset = cursor % ring_bytes_;
        pos->WriteOffset = pos->PlayOffset;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) SetFormat(PKSDATAFORMAT format) override {
        if (!format || format->FormatSize < sizeof(KSDATAFORMAT_WAVEFORMATEX)) {
            return STATUS_INVALID_PARAMETER;
        }
        const auto* wf = reinterpret_cast<const KSDATAFORMAT_WAVEFORMATEX*>(format);
        const ULONG ch = wf->WaveFormatEx.nChannels;
        const ULONG sr = wf->WaveFormatEx.nSamplesPerSec;
        if (ch == 0 || ch > haus::win::wavert::kMaxSupportedChannels || sr < 44100 || sr > 192000) {
            return STATUS_NOT_SUPPORTED;
        }
        channels_ = ch;
        sample_rate_ = sr;
        bits_per_sample_ = wf->WaveFormatEx.wBitsPerSample;
        return STATUS_SUCCESS;
    }

  private:
    ULONGLONG ComputeStreamCursorBytes() const noexcept {
        if (state_ != KSSTATE_RUN || qpc_freq_.QuadPart <= 0) return write_cursor_bytes_;
        const LARGE_INTEGER now = KeQueryPerformanceCounter(nullptr);
        const LONGLONG delta = now.QuadPart - start_qpc_.QuadPart;
        if (delta <= 0) return base_cursor_bytes_;
        const ULONGLONG bytes_per_sec =
            static_cast<ULONGLONG>(sample_rate_) * channels_ * (bits_per_sample_ / 8u);
        return base_cursor_bytes_ +
               (static_cast<ULONGLONG>(delta) * bytes_per_sec) /
                   static_cast<ULONGLONG>(qpc_freq_.QuadPart);
    }

    ULONG channels_{2};
    ULONG sample_rate_{48000};
    ULONG bits_per_sample_{32};
    ULONG ring_bytes_{0};
    ULONG notify_count_{2};
    KSSTATE state_{KSSTATE_STOP};
    LARGE_INTEGER qpc_freq_{};
    LARGE_INTEGER start_qpc_{};
    ULONGLONG base_cursor_bytes_{0};
    ULONGLONG write_cursor_bytes_{0};
    PKEVENT notify_event_{nullptr};
    HANDLE section_handle_{nullptr};
    PVOID section_view_{nullptr};
};

static KSDATARANGE_AUDIO kHausWavePinRanges[] = {
    {
        {
            sizeof(KSDATARANGE_AUDIO),
            0,
            0,
            0,
            { STATICGUIDOF(KSDATAFORMAT_TYPE_AUDIO) },
            { STATICGUIDOF(KSDATAFORMAT_SUBTYPE_IEEE_FLOAT) },
            { STATICGUIDOF(KSDATAFORMAT_SPECIFIER_WAVEFORMATEX) },
        },
        haus::win::wavert::kMaxSupportedChannels,
        32,
        32,
        44100,
        192000,
    },
    {
        {
            sizeof(KSDATARANGE_AUDIO),
            0,
            0,
            0,
            { STATICGUIDOF(KSDATAFORMAT_TYPE_AUDIO) },
            { STATICGUIDOF(KSDATAFORMAT_SUBTYPE_PCM) },
            { STATICGUIDOF(KSDATAFORMAT_SPECIFIER_WAVEFORMATEX) },
        },
        haus::win::wavert::kMaxSupportedChannels,
        16,
        32,
        44100,
        192000,
    },
};

static PKSDATARANGE kHausWavePinRangePtrs[] = {
    reinterpret_cast<PKSDATARANGE>(&kHausWavePinRanges[0]),
    reinterpret_cast<PKSDATARANGE>(&kHausWavePinRanges[1]),
};

static PCPIN_DESCRIPTOR kHausWavePins[] = {
    // Pin 0: Host render sink pin (system applications write audio here)
    {
        1, 1, 0, nullptr,
        {
            0, nullptr, 0, nullptr,
            SIZEOF_ARRAY(kHausWavePinRangePtrs), kHausWavePinRangePtrs,
            KSPIN_DATAFLOW_IN, KSPIN_COMMUNICATION_SINK,
            &KSCATEGORY_AUDIO, nullptr, 0,
        },
    },
    // Pin 1: Bridge render output pin (connects to Topology miniport)
    {
        0, 0, 0, nullptr,
        {
            0, nullptr, 0, nullptr,
            0, nullptr,
            KSPIN_DATAFLOW_OUT, KSPIN_COMMUNICATION_NONE,
            &KSCATEGORY_AUDIO, nullptr, 0,
        },
    },
};

static PCCONNECTION_DESCRIPTOR kHausWaveConnections[] = {
    {PCFILTER_NODE, 0, PCFILTER_NODE, 1},
};

static PCFILTER_DESCRIPTOR kHausWaveFilterDesc = {
    0, nullptr,
    sizeof(PCPIN_DESCRIPTOR), SIZEOF_ARRAY(kHausWavePins), kHausWavePins,
    0, 0, nullptr,
    SIZEOF_ARRAY(kHausWaveConnections), kHausWaveConnections,
    0, nullptr,
};

class CHausMiniportWaveRT final : public IMiniportWaveRT, public CUnknown {
  public:
    DECLARE_STD_UNKNOWN();
    explicit CHausMiniportWaveRT(PUNKNOWN outer) : CUnknown(outer) {}

    STDMETHODIMP NonDelegatingQueryInterface(REFIID iid, PVOID* out) override {
        if (!out) return STATUS_INVALID_PARAMETER;
        if (IsEqualGUIDAligned(iid, IID_IUnknown)) return assign_qi(PUNKNOWN(this), out);
        if (IsEqualGUIDAligned(iid, IID_IMiniport)) return assign_qi(PMINIPORT(this), out);
        if (IsEqualGUIDAligned(iid, IID_IMiniportWaveRT)) return assign_qi(PMINIPORTWAVERT(this), out);
        *out = nullptr;
        return STATUS_INVALID_PARAMETER;
    }

    STDMETHODIMP_(NTSTATUS) Init(PUNKNOWN, PRESOURCELIST, PPORTWAVERT port) override {
        port_ = port;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) GetDescription(PPCFILTER_DESCRIPTOR* out_desc) override {
        if (!out_desc) return STATUS_INVALID_PARAMETER;
        *out_desc = &kHausWaveFilterDesc;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) DataRangeIntersection(
        ULONG, PKSDATARANGE, PKSDATARANGE, ULONG, PVOID, PULONG
    ) override {
        return STATUS_NOT_IMPLEMENTED;
    }

    STDMETHODIMP_(NTSTATUS) GetDeviceDescription(PDEVICE_DESCRIPTION desc) override {
        if (!desc) return STATUS_INVALID_PARAMETER;
        RtlZeroMemory(desc, sizeof(DEVICE_DESCRIPTION));
        desc->Version = DEVICE_DESCRIPTION_VERSION;
        desc->Master = TRUE;
        desc->ScatterGather = TRUE;
        desc->Dma32BitAddresses = TRUE;
        desc->InterfaceType = Internal;
        desc->MaximumLength = 0x10000;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) NewStream(
        PMINIPORTWAVERTSTREAM* out_stream,
        PPORTWAVERTSTREAM,
        ULONG,
        BOOLEAN capture,
        PKSDATAFORMAT format
    ) override {
        if (capture || !out_stream) return STATUS_NOT_SUPPORTED;
        auto* stream = new (NonPagedPoolNx, kHausPoolTag) CHausWaveRtStream(nullptr);
        if (!stream) return STATUS_INSUFFICIENT_RESOURCES;
        stream->AddRef();
        NTSTATUS st = stream->SetFormat(format);
        if (!NT_SUCCESS(st)) {
            stream->Release();
            return st;
        }
        *out_stream = stream;
        return STATUS_SUCCESS;
    }

  private:
    PPORTWAVERT port_{nullptr};
};

static PCPIN_DESCRIPTOR kHausTopologyPins[] = {
    {
        0, 0, 0, nullptr,
        {
            0, nullptr, 0, nullptr, 0, nullptr,
            KSPIN_DATAFLOW_IN, KSPIN_COMMUNICATION_NONE,
            &KSCATEGORY_AUDIO, nullptr, 0,
        },
    },
    {
        0, 0, 0, nullptr,
        {
            0, nullptr, 0, nullptr, 0, nullptr,
            KSPIN_DATAFLOW_OUT, KSPIN_COMMUNICATION_NONE,
            &KSNODETYPE_SPEAKER, nullptr, 0,
        },
    },
};

static PCCONNECTION_DESCRIPTOR kHausTopologyConnections[] = {
    {PCFILTER_NODE, 0, PCFILTER_NODE, 1},
};

static PCFILTER_DESCRIPTOR kHausTopologyFilterDesc = {
    0, nullptr,
    sizeof(PCPIN_DESCRIPTOR), SIZEOF_ARRAY(kHausTopologyPins), kHausTopologyPins,
    0, 0, nullptr,
    SIZEOF_ARRAY(kHausTopologyConnections), kHausTopologyConnections,
    0, nullptr,
};

class CHausMiniportTopology final : public IMiniportTopology, public CUnknown {
  public:
    DECLARE_STD_UNKNOWN();
    explicit CHausMiniportTopology(PUNKNOWN outer) : CUnknown(outer) {}

    STDMETHODIMP NonDelegatingQueryInterface(REFIID iid, PVOID* out) override {
        if (!out) return STATUS_INVALID_PARAMETER;
        if (IsEqualGUIDAligned(iid, IID_IUnknown)) return assign_qi(PUNKNOWN(this), out);
        if (IsEqualGUIDAligned(iid, IID_IMiniport)) return assign_qi(PMINIPORT(this), out);
        if (IsEqualGUIDAligned(iid, IID_IMiniportTopology)) return assign_qi(PMINIPORTTOPOLOGY(this), out);
        *out = nullptr;
        return STATUS_INVALID_PARAMETER;
    }

    STDMETHODIMP_(NTSTATUS) Init(PUNKNOWN, PRESOURCELIST, PPORTTOPOLOGY) override {
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) GetDescription(PPCFILTER_DESCRIPTOR* out_desc) override {
        if (!out_desc) return STATUS_INVALID_PARAMETER;
        *out_desc = &kHausTopologyFilterDesc;
        return STATUS_SUCCESS;
    }

    STDMETHODIMP_(NTSTATUS) DataRangeIntersection(
        ULONG, PKSDATARANGE, PKSDATARANGE, ULONG, PVOID, PULONG
    ) override {
        return STATUS_NOT_IMPLEMENTED;
    }
};

NTSTATUS StartDevice(PDEVICE_OBJECT dev_obj, PIRP irp, PRESOURCELIST res_list) {
    PPORT wave_port = nullptr;
    PPORT topo_port = nullptr;
    NTSTATUS st = PcNewPort(&wave_port, CLSID_PortWaveRT);
    if (!NT_SUCCESS(st)) return st;
    st = PcNewPort(&topo_port, CLSID_PortTopology);
    if (!NT_SUCCESS(st)) {
        wave_port->Release();
        return st;
    }

    auto* wave_mini = new (NonPagedPoolNx, kHausPoolTag) CHausMiniportWaveRT(nullptr);
    auto* topo_mini = new (NonPagedPoolNx, kHausPoolTag) CHausMiniportTopology(nullptr);
    if (!wave_mini || !topo_mini) {
        if (wave_mini) wave_mini->Release();
        if (topo_mini) topo_mini->Release();
        wave_port->Release();
        topo_port->Release();
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    wave_mini->AddRef();
    topo_mini->AddRef();

    st = wave_port->Init(dev_obj, irp, wave_mini, nullptr, res_list);
    if (NT_SUCCESS(st)) st = topo_port->Init(dev_obj, irp, topo_mini, nullptr, res_list);
    if (NT_SUCCESS(st)) st = PcRegisterSubdevice(dev_obj, L"Wave", wave_port);
    if (NT_SUCCESS(st)) st = PcRegisterSubdevice(dev_obj, L"Topology", topo_port);
    if (NT_SUCCESS(st)) st = PcRegisterPhysicalConnection(dev_obj, wave_port, 1, topo_port, 0);

    wave_mini->Release();
    topo_mini->Release();
    wave_port->Release();
    topo_port->Release();
    return st;
}

NTSTATUS AddDevice(PDRIVER_OBJECT drv_obj, PDEVICE_OBJECT pdo) {
    return PcAddAdapterDevice(drv_obj, pdo, StartDevice, 2, 0);
}

} // namespace

extern "C" DRIVER_INITIALIZE DriverEntry;
extern "C" NTSTATUS DriverEntry(PDRIVER_OBJECT drv_obj, PUNICODE_STRING reg_path) {
    return PcInitializeAdapterDriver(drv_obj, reg_path, AddDevice);
}
#endif

namespace haus::win::wavert {

size_t pack_wavert_notification_header(
    uint8_t* dst,
    size_t dst_capacity,
    uint32_t sample_rate,
    uint16_t channels,
    uint16_t bits_per_sample,
    uint32_t frame_count,
    uint64_t qpc_100ns
) noexcept {
    if (!dst || dst_capacity < sizeof(WaveRtCyclicPacketHeader)) return 0;
    WaveRtCyclicPacketHeader hdr{
        0x48575254u,
        sample_rate,
        channels,
        bits_per_sample,
        frame_count,
        qpc_100ns,
    };
    const auto* src = reinterpret_cast<const uint8_t*>(&hdr);
    for (size_t i = 0; i < sizeof(hdr); ++i) {
        dst[i] = src[i];
    }
    return sizeof(hdr);
}

} // namespace haus::win::wavert
