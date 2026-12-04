// SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov.
#include "../macos-hal/broker.hpp"
#include "../src/audio/broker_capture.hpp"
#include <cassert>
#include <filesystem>
#include <fstream>
#include <sys/wait.h>
#include <spawn.h>
extern char** environ;

namespace {
std::string status(int fd) {
    haus::ipc::Header h{};
    assert(haus::ipc::receive(fd, &h, sizeof(h)));
    assert(h.kind == haus::ipc::status && h.size < 4096);
    std::string s(h.size, '\0');
    assert(haus::ipc::receive(fd, s.data(), s.size()));
    return s;
}
template<class Predicate> void wait(Predicate predicate) {
    for (int i=0; i<500 && !predicate(); ++i) std::this_thread::sleep_for(std::chrono::milliseconds(2));
    assert(predicate());
}
}

int main(int argc, char** argv) {
    assert(argc == 2);
    const std::string base = "/tmp/haus-broker-" + std::to_string(::getpid());
    std::filesystem::create_directory(base);
    ::chmod(base.c_str(), 0700);
    const auto path = base + "/pcm.sock";
    auto ring = std::make_unique<haus::hal::SharedAudioRing>();
    ring->abi_flags = haus::hal::kDriverVersion;
    std::atomic<uid_t> allowed{::geteuid()};
    haus::hal::PcmBroker broker;
    assert(broker.start(*ring, path, [&] { return allowed.load(); }));
    auto connect = [&] {
        const int fd = haus::audio::connect_driver_broker(path, ::geteuid());
        assert(fd >= 0); return fd;
    };
    haus::ipc::Request request;
    // The kernel-identified peer must match the authorized console user.
    allowed.store(::geteuid()+1);
    int fd = connect();
    assert(status(fd).find("driver_peer_not_authorized") != std::string::npos);
    ::close(fd);
    wait([&] { return !ring->consumer_connected.load(); });
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    allowed.store(::geteuid());
    assert(haus::audio::connect_driver_broker(path, ::geteuid()+1) < 0);
    // Malformed version is rejected before claiming the ring.
    fd = connect();
    auto bad = request; bad.version_value = 999;
    assert(haus::ipc::send(fd, &bad, sizeof(bad)));
    char byte{}; assert(::recv(fd, &byte, 1, 0) <= 0); ::close(fd);
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    // A valid session owns one consumer. A second session cannot take it over.
    fd = connect();
    assert(haus::ipc::send(fd, &request, sizeof(request)));
    assert(status(fd).find("\"type\":\"ready\"") != std::string::npos);
    int second = connect();
    assert(status(second).find("consumer_already_active") != std::string::npos);
    ::close(second);
    // Revocation closes the stream and releases ownership without exporting a persistent FD.
    allowed.store(::geteuid()+1);
    assert(status(fd).find("driver_console_changed") != std::string::npos);
    ::close(fd);
    wait([&] { return !ring->consumer_connected.load(); });
    allowed.store(::geteuid());
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    // Exercise the real helper process, packet framing and exact PCM across a StartIO reset.
    const auto output = base + "/pcm";
    std::vector<std::string> environment;
    for (char** e=environ; *e; ++e) {
        const std::string value(*e);
        if (!value.starts_with("HAUS_AUDIO_SHM_PATH=") && !value.starts_with("HAUS_AUDIO_BROKER_PATH="))
            environment.push_back(value);
    }
    environment.push_back("HAUS_AUDIO_BROKER_PATH=" + path);
    std::vector<char*> env;
    for (auto& value : environment) env.push_back(value.data());
    env.push_back(nullptr);
    std::vector<std::string> arguments{argv[1], "--capture-driver", "--max-frames", "4096", "--capture-out-file", output};
    std::vector<char*> args;
    for (auto& value : arguments) args.push_back(value.data());
    args.push_back(nullptr);
    int ready_pipe[2]; assert(::pipe(ready_pipe) == 0);
    posix_spawn_file_actions_t actions;
    assert(::posix_spawn_file_actions_init(&actions) == 0);
    assert(::posix_spawn_file_actions_adddup2(&actions, ready_pipe[1], STDOUT_FILENO) == 0);
    assert(::posix_spawn_file_actions_addclose(&actions, ready_pipe[0]) == 0);
    assert(::posix_spawn_file_actions_addclose(&actions, ready_pipe[1]) == 0);
    pid_t child{};
    assert(::posix_spawn(&child, argv[1], &actions, nullptr, args.data(), env.data()) == 0);
    ::posix_spawn_file_actions_destroy(&actions);
    ::close(ready_pipe[1]);
    std::string ready;
    char next{};
    while (::read(ready_pipe[0], &next, 1) == 1 && next != '\n') ready += next;
    assert(ready.find("\"type\":\"ready\"") != std::string::npos);
    ring->reset(); // A late OS StartIO must not turn an admitted idle route into an error.
    std::array<float, 256*2> samples{};
    for (int block=0; block<16; ++block) {
        for (int f=0; f<256; ++f) {
            samples[f*2] = static_cast<float>(block*256+f)/8192;
            samples[f*2+1] = -samples[f*2];
        }
        assert(ring->write_interleaved(samples.data(), 256, 2) == 256);
        std::this_thread::sleep_for(std::chrono::milliseconds(6));
    }
    int result{}; assert(::waitpid(child, &result, 0) == child);
    assert(WIFEXITED(result) && WEXITSTATUS(result) == 0);
    ::close(ready_pipe[0]);
    std::ifstream file(output, std::ios::binary);
    uint64_t frames=0;
    while (file.peek() != EOF) {
        uint32_t size{}; double pts{};
        file.read(reinterpret_cast<char*>(&size), 4);
        file.read(reinterpret_cast<char*>(&pts), 8);
        assert(size > 8 && (size-8)%8 == 0);
        assert(std::abs(pts-static_cast<double>(frames)/48000) < 1e-9);
        std::vector<float> data((size-8)/4);
        file.read(reinterpret_cast<char*>(data.data()), size-8);
        assert(file);
        for (size_t i=0; i<data.size(); i+=2) {
            const float expected = static_cast<float>(frames+i/2)/8192;
            assert(data[i] == expected && data[i+1] == -expected);
        }
        frames += data.size()/2;
    }
    assert(frames == 4096);
    wait([&] { return !ring->consumer_connected.load(); });
    broker.stop();
    assert(!std::filesystem::exists(path));
    // Never unlink a foreign endpoint or a symlink, including during failed-start cleanup.
    const auto sentinel = base + "/sentinel";
    { std::ofstream s(sentinel); s << "private"; }
    std::filesystem::create_symlink(sentinel, path);
    assert(!broker.start(*ring, path));
    broker.stop();
    assert(std::filesystem::is_symlink(path));
    std::filesystem::remove_all(base);
}
