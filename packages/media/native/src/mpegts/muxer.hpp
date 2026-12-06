/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

#pragma once

#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <vector>
#include "homekit/cache.hpp"

namespace haus {

inline uint32_t mpegts_crc32(const uint8_t* data, size_t len) {
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= static_cast<uint32_t>(data[i]) << 24;
        for (int b = 0; b < 8; ++b) {
            if (crc & 0x80000000u)
                crc = (crc << 1) ^ 0x04C11DB7u;
            else
                crc <<= 1;
        }
    }
    return crc;
}

struct H264AccessUnit {
    uint32_t rtp_ts = 0;
    bool is_idr = false;
    std::vector<uint8_t> annexb;
};

struct AdtsFrame {
    uint32_t rtp_ts_16k = 0;
    std::vector<uint8_t> bytes;
};

/** Reassembles RTP H.264 packets (Single NAL, STAP-A, FU-A) into Annex-B access units. */
class H264AuAssembler {
public:
    void reset(bool clear_params = false) {
        cur_payload_.clear();
        fu_buf_.clear();
        fu_active_ = false;
        has_cur_ts_ = false;
        cur_ts_ = 0;
        cur_is_idr_ = false;
        cur_has_slice_ = false;
        cur_has_sps_ = false;
        cur_has_pps_ = false;
        if (clear_params) {
            sps_nalu_.clear();
            pps_nalu_.clear();
        }
    }

    void push_rtp(const uint8_t* data, size_t len, std::vector<H264AccessUnit>& out) {
        const size_t hdr = rtp_header_length(data, len);
        if (hdr == 0 || len <= hdr)
            return;
        const uint8_t* p = data + hdr;
        const size_t plen = len - hdr;
        const uint32_t ts = (static_cast<uint32_t>(data[4]) << 24) |
                            (static_cast<uint32_t>(data[5]) << 16) |
                            (static_cast<uint32_t>(data[6]) << 8) | data[7];
        const bool marker = (data[1] & 0x80) != 0;

        if (has_cur_ts_ && ts != cur_ts_) {
            if (cur_has_slice_)
                emit_current(out);
            else
                reset_current();
        }
        cur_ts_ = ts;
        has_cur_ts_ = true;

        const uint8_t nal = p[0] & 0x1F;
        if (nal >= 1 && nal <= 23) {
            fu_active_ = false;
            fu_buf_.clear();
            append_nalu(p, plen);
        } else if (nal == 24) {
            fu_active_ = false;
            fu_buf_.clear();
            size_t off = 1;
            while (off + 2 <= plen) {
                const size_t nlen = (static_cast<size_t>(p[off]) << 8) | p[off + 1];
                off += 2;
                if (nlen == 0 || off + nlen > plen)
                    break;
                append_nalu(p + off, nlen);
                off += nlen;
            }
        } else if (nal == 28 && plen >= 2) {
            const bool start = (p[1] & 0x80) != 0;
            const bool end = (p[1] & 0x40) != 0;
            const uint8_t ftype = p[1] & 0x1F;
            if (start) {
                fu_buf_.clear();
                fu_buf_.reserve(plen + 1024);
                fu_buf_.push_back(static_cast<uint8_t>((p[0] & 0xE0) | ftype));
                fu_buf_.insert(fu_buf_.end(), p + 2, p + plen);
                fu_active_ = true;
            } else if (fu_active_) {
                if (fu_buf_.size() + (plen - 2) <= kMaxNaluBytes)
                    fu_buf_.insert(fu_buf_.end(), p + 2, p + plen);
                else {
                    fu_buf_.clear();
                    fu_active_ = false;
                }
            }
            if (end && fu_active_) {
                append_nalu(fu_buf_.data(), fu_buf_.size());
                fu_buf_.clear();
                fu_active_ = false;
            }
        }

        if (marker && cur_has_slice_ && !fu_active_)
            emit_current(out);
    }

private:
    static constexpr size_t kMaxNaluBytes = 2 * 1024 * 1024;

    void reset_current() {
        cur_payload_.clear();
        fu_buf_.clear();
        fu_active_ = false;
        has_cur_ts_ = false;
        cur_is_idr_ = false;
        cur_has_slice_ = false;
        cur_has_sps_ = false;
        cur_has_pps_ = false;
    }

    static void append_start_code(std::vector<uint8_t>& dst) {
        dst.push_back(0x00);
        dst.push_back(0x00);
        dst.push_back(0x00);
        dst.push_back(0x01);
    }

    void append_nalu(const uint8_t* nalu, size_t nlen) {
        if (!nalu || nlen == 0)
            return;
        const uint8_t ntype = nalu[0] & 0x1F;
        if (ntype == 9)
            return;  // Single leading AUD is synthesized in emit_current().
        if (ntype == 7) {
            sps_nalu_.assign(nalu, nalu + nlen);
            cur_has_sps_ = true;
        } else if (ntype == 8) {
            pps_nalu_.assign(nalu, nalu + nlen);
            cur_has_pps_ = true;
        } else if (ntype == 5) {
            cur_is_idr_ = true;
            cur_has_slice_ = true;
        } else if (ntype == 1) {
            cur_has_slice_ = true;
        }
        append_start_code(cur_payload_);
        cur_payload_.insert(cur_payload_.end(), nalu, nalu + nlen);
    }

    void emit_current(std::vector<H264AccessUnit>& out) {
        H264AccessUnit au;
        au.rtp_ts = cur_ts_;
        au.is_idr = cur_is_idr_;
        au.annexb.reserve(
            6 + cur_payload_.size() +
            (cur_is_idr_ ? (sps_nalu_.size() + pps_nalu_.size() + 8) : 0));
        // AUD delimits every access unit cleanly for MPEG-TS parsers.
        static constexpr uint8_t kAud[6] = {0x00, 0x00, 0x00, 0x01, 0x09, 0xF0};
        au.annexb.insert(au.annexb.end(), kAud, kAud + sizeof(kAud));
        if (cur_is_idr_) {
            if (!cur_has_sps_ && !sps_nalu_.empty()) {
                append_start_code(au.annexb);
                au.annexb.insert(au.annexb.end(), sps_nalu_.begin(), sps_nalu_.end());
            }
            if (!cur_has_pps_ && !pps_nalu_.empty()) {
                append_start_code(au.annexb);
                au.annexb.insert(au.annexb.end(), pps_nalu_.begin(), pps_nalu_.end());
            }
        }
        au.annexb.insert(au.annexb.end(), cur_payload_.begin(), cur_payload_.end());
        out.push_back(std::move(au));
        reset_current();
    }

    std::vector<uint8_t> sps_nalu_;
    std::vector<uint8_t> pps_nalu_;
    std::vector<uint8_t> cur_payload_;
    std::vector<uint8_t> fu_buf_;
    bool fu_active_ = false;
    bool has_cur_ts_ = false;
    uint32_t cur_ts_ = 0;
    bool cur_is_idr_ = false;
    bool cur_has_slice_ = false;
    bool cur_has_sps_ = false;
    bool cur_has_pps_ = false;
};

/** Extracts one or more 16 kHz mono AAC-LC ADTS frames from an RFC 3640 aac-hbr RTP packet. */
inline void extract_aac_hbr_adts(const uint8_t* data, size_t len, std::vector<AdtsFrame>& out) {
    const size_t hdr = rtp_header_length(data, len);
    if (hdr == 0 || len < hdr + 4)
        return;
    const uint8_t* p = data + hdr;
    const size_t plen = len - hdr;
    const uint32_t base_ts = (static_cast<uint32_t>(data[4]) << 24) |
                             (static_cast<uint32_t>(data[5]) << 16) |
                             (static_cast<uint32_t>(data[6]) << 8) | data[7];
    const size_t au_hdr_bits = (static_cast<size_t>(p[0]) << 8) | p[1];
    if (au_hdr_bits < 16 || (au_hdr_bits % 16) != 0)
        return;
    const size_t au_count = au_hdr_bits / 16;
    if (au_count == 0 || au_count > 32)
        return;
    const size_t hdr_bytes = 2 + au_count * 2;
    if (plen <= hdr_bytes)
        return;

    size_t data_off = hdr_bytes;
    for (size_t i = 0; i < au_count; ++i) {
        const uint16_t au_hdr =
            static_cast<uint16_t>((static_cast<uint16_t>(p[2 + i * 2]) << 8) | p[3 + i * 2]);
        const size_t au_size = static_cast<size_t>(au_hdr >> 3);
        if (au_size == 0 || data_off + au_size > plen || 7 + au_size > 8191)
            break;
        const size_t frame_len = 7 + au_size;
        AdtsFrame frame;
        frame.rtp_ts_16k = base_ts + static_cast<uint32_t>(i * 1024u);
        frame.bytes.reserve(frame_len);
        // MPEG-4, Layer 0, no CRC, AAC-LC (profile=1), 16000 Hz (index=8), mono (ch=1).
        frame.bytes.push_back(0xFF);
        frame.bytes.push_back(0xF1);
        frame.bytes.push_back(0x60);
        frame.bytes.push_back(static_cast<uint8_t>(0x40 | ((frame_len >> 11) & 0x03)));
        frame.bytes.push_back(static_cast<uint8_t>((frame_len >> 3) & 0xFF));
        frame.bytes.push_back(static_cast<uint8_t>(((frame_len & 0x07) << 5) | 0x1F));
        frame.bytes.push_back(0xFC);
        frame.bytes.insert(frame.bytes.end(), p + data_off, p + data_off + au_size);
        out.push_back(std::move(frame));
        data_off += au_size;
    }
}

/** ISO/IEC 13818-1 MPEG-TS 188-byte packetizer for H.264 video + optional ADTS AAC audio. */
class MpegTsMuxer {
public:
    static constexpr uint16_t kPatPid = 0x0000;
    static constexpr uint16_t kPmtPid = 0x1000;
    static constexpr uint16_t kVideoPid = 0x0100;
    static constexpr uint16_t kAudioPid = 0x0101;
    static constexpr size_t kPacketSize = 188;

    void write_pat(std::vector<uint8_t>& out) {
        std::array<uint8_t, 12> sec = {
            0x00, 0xB0, 0x0D, 0x00, 0x01, 0xC1, 0x00, 0x00, 0x00, 0x01, 0xF0, 0x00,
        };
        write_psi_packet(out, kPatPid, cc_pat_, sec.data(), sec.size());
    }

    void write_pmt(std::vector<uint8_t>& out, bool with_audio, uint8_t version = 0) {
        std::array<uint8_t, 24> sec{};
        const size_t es_bytes = with_audio ? 10 : 5;
        const size_t sec_len = 9 + es_bytes + 4;  // header after len + ES entries + CRC32
        size_t pos = 0;
        sec[pos++] = 0x02;
        sec[pos++] = static_cast<uint8_t>(0xB0 | ((sec_len >> 8) & 0x0F));
        sec[pos++] = static_cast<uint8_t>(sec_len & 0xFF);
        sec[pos++] = 0x00;
        sec[pos++] = 0x01;
        sec[pos++] = static_cast<uint8_t>(0xC1 | ((version & 0x1F) << 1));
        sec[pos++] = 0x00;
        sec[pos++] = 0x00;
        sec[pos++] = static_cast<uint8_t>(0xE0 | ((kVideoPid >> 8) & 0x1F));
        sec[pos++] = static_cast<uint8_t>(kVideoPid & 0xFF);
        sec[pos++] = 0xF0;
        sec[pos++] = 0x00;
        // Video ES: H.264 (0x1B)
        sec[pos++] = 0x1B;
        sec[pos++] = static_cast<uint8_t>(0xE0 | ((kVideoPid >> 8) & 0x1F));
        sec[pos++] = static_cast<uint8_t>(kVideoPid & 0xFF);
        sec[pos++] = 0xF0;
        sec[pos++] = 0x00;
        if (with_audio) {
            // Audio ES: ISO/IEC 13818-7 ADTS AAC (0x0F)
            sec[pos++] = 0x0F;
            sec[pos++] = static_cast<uint8_t>(0xE0 | ((kAudioPid >> 8) & 0x1F));
            sec[pos++] = static_cast<uint8_t>(kAudioPid & 0xFF);
            sec[pos++] = 0xF0;
            sec[pos++] = 0x00;
        }
        write_psi_packet(out, kPmtPid, cc_pmt_, sec.data(), pos);
    }

    void write_video_au(std::vector<uint8_t>& out, const uint8_t* data, size_t len, uint64_t pts_90k,
                        bool is_idr, bool emit_pcr = true) {
        write_pes(out, kVideoPid, 0xE0, cc_video_, data, len, pts_90k, emit_pcr, is_idr);
    }

    void write_audio_adts(std::vector<uint8_t>& out, const uint8_t* data, size_t len, uint64_t pts_90k) {
        write_pes(out, kAudioPid, 0xC0, cc_audio_, data, len, pts_90k, false, false);
    }

private:
    static void write_psi_packet(std::vector<uint8_t>& out, uint16_t pid, uint8_t& cc,
                                 const uint8_t* sec, size_t sec_len) {
        std::array<uint8_t, kPacketSize> pkt{};
        pkt.fill(0xFF);
        pkt[0] = 0x47;
        pkt[1] = static_cast<uint8_t>(0x40 | ((pid >> 8) & 0x1F));
        pkt[2] = static_cast<uint8_t>(pid & 0xFF);
        pkt[3] = static_cast<uint8_t>(0x10 | (cc++ & 0x0F));
        pkt[4] = 0x00;  // pointer_field
        std::memcpy(pkt.data() + 5, sec, sec_len);
        const uint32_t crc = mpegts_crc32(sec, sec_len);
        const size_t crc_off = 5 + sec_len;
        pkt[crc_off] = static_cast<uint8_t>((crc >> 24) & 0xFF);
        pkt[crc_off + 1] = static_cast<uint8_t>((crc >> 16) & 0xFF);
        pkt[crc_off + 2] = static_cast<uint8_t>((crc >> 8) & 0xFF);
        pkt[crc_off + 3] = static_cast<uint8_t>(crc & 0xFF);
        out.insert(out.end(), pkt.begin(), pkt.end());
    }

    static void encode_pts(uint8_t* dst, uint64_t pts_90k) {
        const uint64_t p = pts_90k & 0x1FFFFFFFFULL;
        dst[0] = static_cast<uint8_t>(0x21 | (((p >> 30) & 0x07) << 1));
        dst[1] = static_cast<uint8_t>((p >> 22) & 0xFF);
        dst[2] = static_cast<uint8_t>(0x01 | (((p >> 15) & 0x7F) << 1));
        dst[3] = static_cast<uint8_t>((p >> 7) & 0xFF);
        dst[4] = static_cast<uint8_t>(0x01 | ((p & 0x7F) << 1));
    }

    static void write_pes(std::vector<uint8_t>& out, uint16_t pid, uint8_t stream_id, uint8_t& cc,
                          const uint8_t* data, size_t len, uint64_t pts_90k, bool emit_pcr,
                          bool random_access) {
        if (!data || len == 0)
            return;
        std::array<uint8_t, 14> pes_hdr{};
        pes_hdr[0] = 0x00;
        pes_hdr[1] = 0x00;
        pes_hdr[2] = 0x01;
        pes_hdr[3] = stream_id;
        const size_t pes_len = 8 + len;
        const uint16_t encoded_len =
            (stream_id == 0xE0 && pes_len > 0xFFFFu) ? 0u : static_cast<uint16_t>(pes_len);
        pes_hdr[4] = static_cast<uint8_t>((encoded_len >> 8) & 0xFF);
        pes_hdr[5] = static_cast<uint8_t>(encoded_len & 0xFF);
        pes_hdr[6] = 0x80;
        pes_hdr[7] = 0x80;  // PTS only
        pes_hdr[8] = 0x05;  // PES_header_data_length
        encode_pts(pes_hdr.data() + 9, pts_90k);

        const size_t total = pes_hdr.size() + len;
        size_t offset = 0;
        bool first = true;
        while (offset < total) {
            std::array<uint8_t, kPacketSize> pkt{};
            pkt[0] = 0x47;
            pkt[1] = static_cast<uint8_t>((first ? 0x40 : 0x00) | ((pid >> 8) & 0x1F));
            pkt[2] = static_cast<uint8_t>(pid & 0xFF);

            const size_t remaining = total - offset;
            const bool need_pcr = first && emit_pcr;
            const bool need_rai = first && random_access;
            size_t min_af = 0;
            if (need_pcr)
                min_af = 8;  // length(1) + flags(1) + PCR(6)
            else if (need_rai)
                min_af = 2;  // length(1) + flags(1)

            const size_t max_payload = 184 - min_af;
            const size_t take = std::min(remaining, max_payload);
            const size_t af_total = 184 - take;

            size_t pos = 4;
            if (af_total == 0) {
                pkt[3] = static_cast<uint8_t>(0x10 | (cc++ & 0x0F));
            } else {
                pkt[3] = static_cast<uint8_t>(0x30 | (cc++ & 0x0F));
                pkt[pos++] = static_cast<uint8_t>(af_total - 1);
                if (af_total > 1) {
                    pkt[pos++] = static_cast<uint8_t>((need_rai ? 0x40 : 0x00) | (need_pcr ? 0x10 : 0x00));
                    if (need_pcr) {
                        const uint64_t pcr = pts_90k & 0x1FFFFFFFFULL;
                        pkt[pos++] = static_cast<uint8_t>((pcr >> 25) & 0xFF);
                        pkt[pos++] = static_cast<uint8_t>((pcr >> 17) & 0xFF);
                        pkt[pos++] = static_cast<uint8_t>((pcr >> 9) & 0xFF);
                        pkt[pos++] = static_cast<uint8_t>((pcr >> 1) & 0xFF);
                        pkt[pos++] = static_cast<uint8_t>(((pcr & 0x01) << 7) | 0x7E);
                        pkt[pos++] = 0x00;
                    }
                    const size_t pad_end = 4 + af_total;
                    if (pos < pad_end) {
                        std::memset(pkt.data() + pos, 0xFF, pad_end - pos);
                        pos = pad_end;
                    }
                }
            }

            size_t copied = 0;
            if (offset < pes_hdr.size()) {
                const size_t hdr_copy = std::min(take, pes_hdr.size() - offset);
                std::memcpy(pkt.data() + pos, pes_hdr.data() + offset, hdr_copy);
                pos += hdr_copy;
                offset += hdr_copy;
                copied += hdr_copy;
            }
            if (copied < take) {
                const size_t data_copy = take - copied;
                std::memcpy(pkt.data() + pos, data + (offset - pes_hdr.size()), data_copy);
                offset += data_copy;
            }
            out.insert(out.end(), pkt.begin(), pkt.end());
            first = false;
        }
    }

    uint8_t cc_pat_ = 0;
    uint8_t cc_pmt_ = 0;
    uint8_t cc_video_ = 0;
    uint8_t cc_audio_ = 0;
};

}  // namespace haus
