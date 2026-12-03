// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

namespace {
uint32_t read_u32_le(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
}
} // namespace

int main(int argc, char** argv) {
    if (argc < 3) {
        std::cerr << "usage: hal_ipc_test <producer_bin> <output_bin>\n";
        return 2;
    }
    const std::string producer_bin = argv[1];
    const std::string output_bin = argv[2];
    const std::string tmp_dir = "/tmp";
    const std::string pid = std::to_string(::getpid());
    const std::string shm_path = tmp_dir + "/haus-ipc-shm-" + pid + ".bin";
    const std::string cap_path = tmp_dir + "/haus-ipc-cap-" + pid + ".bin";
    std::remove(shm_path.c_str());
    std::remove(cap_path.c_str());

    const pid_t prod_pid = ::fork();
    assert(prod_pid >= 0);
    if (prod_pid == 0) {
        execl(producer_bin.c_str(), producer_bin.c_str(), shm_path.c_str(), "48000", "6", "2048", nullptr);
        _exit(127);
    }

    const pid_t cons_pid = ::fork();
    assert(cons_pid >= 0);
    if (cons_pid == 0) {
        execl(
            output_bin.c_str(),
            output_bin.c_str(),
            "--capture-shm",
            shm_path.c_str(),
            "--capture-out-file",
            cap_path.c_str(),
            "--channels",
            "6",
            "--sample-rate",
            "48000",
            "--max-frames",
            "2048",
            nullptr
        );
        _exit(127);
    }

    int prod_status = 0;
    int cons_status = 0;
    assert(::waitpid(prod_pid, &prod_status, 0) == prod_pid);
    assert(::waitpid(cons_pid, &cons_status, 0) == cons_pid);
    assert(WIFEXITED(prod_status) && WEXITSTATUS(prod_status) == 0);
    assert(WIFEXITED(cons_status) && WEXITSTATUS(cons_status) == 0);

    std::ifstream in(cap_path, std::ios::binary);
    assert(in.is_open());
    std::vector<uint8_t> raw((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    std::remove(shm_path.c_str());
    std::remove(cap_path.c_str());

    size_t offset = 0;
    uint64_t total_frames = 0;
    float max_ch0 = 0.0f;
    float max_ch5 = 0.0f;
    while (offset + 4 <= raw.size()) {
        const uint32_t pkt_len = read_u32_le(raw.data() + offset);
        offset += 4;
        assert(pkt_len >= 8 + 6 * 4);
        assert((pkt_len - 8) % (6 * 4) == 0);
        assert(offset + pkt_len <= raw.size());
        const uint32_t frames = (pkt_len - 8) / (6 * 4);
        const auto* samples = raw.data() + offset + 8;
        for (uint32_t f = 0; f < frames; ++f) {
            float ch0 = 0.0f;
            float ch5 = 0.0f;
            std::memcpy(&ch0, samples + (f * 6 + 0) * 4, 4);
            std::memcpy(&ch5, samples + (f * 6 + 5) * 4, 4);
            max_ch0 = std::max(max_ch0, std::abs(ch0));
            max_ch5 = std::max(max_ch5, std::abs(ch5));
        }
        total_frames += frames;
        offset += pkt_len;
    }

    assert(offset == raw.size());
    assert(total_frames == 2048);
    assert(max_ch0 > 0.20f);
    assert(std::abs(max_ch5 - 0.30f) < 0.01f);
    std::cout << "hal_ipc_test passed: " << total_frames << " 6ch frames across 2 processes\n";
    return 0;
}
