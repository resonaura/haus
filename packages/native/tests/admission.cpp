/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of the camera classifier and device admission: the C ABI build
 * (src/camera, src/admission), the C++ API (the host registry for admission) and the retired
 * C11 code (tests/reference/camera.c and admission.c, with the C11 registry and policy).
 * Evidence is drawn around what the classifier recognises: listed and neighbouring identifiers,
 * HAP services in short and UUID form in any case and padding, DNS-SD types with ".local",
 * trailing dots and whitespace, and null entries. Admission runs on registries filled to and
 * past capacity under random policies, designs, addresses and stable ids.
 *
 * One difference is intended: a list pointer that is null while its count is not counts as
 * absent, where the C code read through it. Those cases compare the port with the same
 * evidence without the list.
 */

#include "haus/camera.hpp"
#include "haus/host/protocols.hpp"
#include "haus/runtime/admission.hpp"
#include "protocols/net.hpp"

#include <array>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

extern "C" {
bool ref_camera_service_type_is(const char *type, const char *want);
bool ref_camera_name_is(const char *name, const char *want);
bool ref_camera_hap_service_code(const char *text, uint32_t *out);
bool ref_camera_txt_number(const char *text, uint32_t *out);
uint32_t ref_camera_classify(const haus_camera_evidence_t *ev);
uint32_t ref_camera_classify_advert(const char *service_type, const char *dt, const char *ci);
bool ref_design_serves(const uint8_t *design_mask, unsigned code);
uint32_t ref_camera_refusal(const uint8_t *design_mask, const haus_camera_evidence_t *evidence);
haus_admit_result_t ref_local_registry_admit(haus_local_registry_t *reg, const haus_net_policy_t *policy,
                                             const uint8_t *design_mask, uint32_t device_id, haus_local_proto_t proto,
                                             const haus_net_addr_t *addr, const char *stable_id,
                                             const haus_camera_evidence_t *evidence, uint32_t *signals_out);
bool ref_advert_admissible(const uint8_t *design_mask, const char *service_type, const char *dt, const char *ci);
void ref_local_registry_init(haus_local_registry_t *reg);
}

namespace {

using prototest::Random;
namespace camera = haus::camera;
namespace runtime = haus::runtime;

uint64_t gSeed = 0;
uint64_t gOps = 0;
uint64_t gSignals[6] = {};
uint64_t gRefused = 0;
uint64_t gAdmitted = 0;
uint64_t gDangling = 0;

void check(bool ok, const char *what) {
    if (ok) return;
    std::fprintf(stderr, "admission differential FAILED: seed=%llu %s\n", static_cast<unsigned long long>(gSeed), what);
    std::exit(1);
}

/** Owns the strings and arrays one evidence record points into. */
struct Evidence {
    std::vector<uint32_t> types, clusters;
    std::vector<std::string> hap, svc, plat;
    std::vector<const char *> hapPtr, svcPtr, platPtr;
    haus_camera_evidence_t ev{};
};

std::string pad(Random &rng, std::string s) {
    static constexpr std::array<const char *, 6> ws = {"", " ", "\t", "\n", "\r\v", "\f "};
    if (rng.chance(3)) s = ws[rng.below(ws.size())] + s;
    if (rng.chance(3)) s += ws[rng.below(ws.size())];
    return s;
}

std::string mixCase(Random &rng, std::string s) {
    if (rng.chance(2))
        for (char &c : s)
            if (c >= 'a' && c <= 'z' && rng.chance(2)) c = static_cast<char>(c - 'a' + 'A');
    return s;
}

uint32_t identifier(Random &rng, const uint32_t *set, size_t n) {
    const uint32_t v = set[rng.below(static_cast<uint32_t>(n))];
    switch (rng.below(4)) {
    case 0: return v + rng.below(3) - 1U;
    case 1: return rng.chance(2) ? static_cast<uint32_t>(rng.next()) : rng.below(0x600);
    default: return v;
    }
}

std::string hapService(Random &rng) {
    static constexpr std::array<const char *, 9> other = {"", "11g", "123456789", "-0000-1000-8000-0026BB765291",
                                                          "0", "1100", "fffffffff", "0x110", "110-0000-1000-8000-0026BB765290"};
    if (rng.chance(5)) return pad(rng, other[rng.below(other.size())]);
    const uint32_t code = rng.chance(3) ? rng.below(0x300) : camera::kServices[rng.below(camera::kServices.size())];
    char buf[16];
    std::snprintf(buf, sizeof buf, rng.chance(2) ? "%x" : "%08X", code);
    std::string s = buf;
    if (rng.chance(2)) s += "-0000-1000-8000-0026BB765291";
    return pad(rng, mixCase(rng, s));
}

std::string serviceType(Random &rng) {
    static constexpr std::array<const char *, 9> base = {"_rtsp._tcp", "_axis-video._tcp", "_hap._tcp", "_rtsp._udp",
                                                         "_matterc._udp", "_http._tcp", "_rtsp", "", "x_rtsp._tcp"};
    std::string s = base[rng.below(base.size())];
    if (rng.chance(2)) s += rng.chance(2) ? ".local" : ".LOCAL";
    for (uint32_t dots = rng.below(3); dots > 0; --dots) s += '.';
    if (rng.chance(10)) s += rng.chance(2) ? " ." : ".lan";
    return pad(rng, mixCase(rng, s));
}

std::string platform(Random &rng) {
    static constexpr std::array<const char *, 9> names = {"camera",  "cameras",       "light",   "",       "camer",
                                                          "cam era", "camera.local", "camera.", "camera.."};
    return pad(rng, mixCase(rng, names[rng.below(names.size())]));
}

template <class F> void strings(Random &rng, std::vector<std::string> &out, std::vector<const char *> &ptrs, F make) {
    const uint32_t n = rng.chance(3) ? 0U : 1U + rng.below(4);
    out.clear();
    for (uint32_t i = 0; i < n; ++i) out.push_back(make(rng));
    ptrs.clear();
    for (const std::string &s : out) ptrs.push_back(rng.chance(12) ? nullptr : s.c_str());
}

void fill(Random &rng, Evidence &e) {
    e.types.clear();
    e.clusters.clear();
    for (uint32_t n = rng.chance(2) ? 0U : 1U + rng.below(4); n > 0; --n)
        e.types.push_back(identifier(rng, camera::kDeviceTypes.data(), camera::kDeviceTypes.size()));
    for (uint32_t n = rng.chance(2) ? 0U : 1U + rng.below(4); n > 0; --n)
        e.clusters.push_back(identifier(rng, camera::kClusters.data(), camera::kClusters.size()));
    strings(rng, e.hap, e.hapPtr, hapService);
    strings(rng, e.svc, e.svcPtr, serviceType);
    strings(rng, e.plat, e.platPtr, platform);
    const int32_t category = rng.chance(4) ? static_cast<int32_t>(rng.next()) : static_cast<int32_t>(rng.below(24)) - 3;
    e.ev = haus_camera_evidence_t{e.types.data(), e.types.size(), e.clusters.data(), e.clusters.size(), category,
                                  e.hapPtr.data(), e.hapPtr.size(), e.svcPtr.data(), e.svcPtr.size(),
                                  e.platPtr.data(), e.platPtr.size()};
    // Empty lists sometimes come without their pointer, as C callers write them.
    if (e.types.empty() && rng.chance(2)) e.ev.matter_device_types = nullptr;
    if (e.svcPtr.empty() && rng.chance(2)) e.ev.service_types = nullptr;
}

/** The evidence with every list whose pointer is null and count is not dropped. */
haus_camera_evidence_t withoutDangling(haus_camera_evidence_t ev) {
    if (ev.matter_device_types == nullptr) ev.matter_device_type_count = 0U;
    if (ev.matter_clusters == nullptr) ev.matter_cluster_count = 0U;
    if (ev.hap_services == nullptr) ev.hap_service_count = 0U;
    if (ev.service_types == nullptr) ev.service_type_count = 0U;
    if (ev.platforms == nullptr) ev.platform_count = 0U;
    return ev;
}

void classifyOp(Random &rng) {
    Evidence e;
    fill(rng, e);
    haus_camera_evidence_t ev = e.ev;
    const bool dangling = rng.chance(20);
    if (dangling) {
        switch (rng.below(3)) {
        case 0: ev.matter_clusters = nullptr; ev.matter_cluster_count = 1U + rng.below(3); break;
        case 1: ev.hap_services = nullptr; ev.hap_service_count = 1U + rng.below(3); break;
        default: ev.platforms = nullptr; ev.platform_count = 1U + rng.below(3); break;
        }
        ++gDangling;
    }
    const uint32_t a = haus_camera_classify(&ev);
    check(a == camera::classify(ev), "classify: C ABI and C++");
    // The C code would read through a dangling list; it gets the same evidence without it.
    const haus_camera_evidence_t clean = withoutDangling(ev);
    check(a == ref_camera_classify(&clean), dangling ? "a dangling list counts as absent" : "classify: C11");
    for (int bit = 0; bit < 6; ++bit) gSignals[bit] += (a >> bit) & 1U;
    ++gOps;
}

void stringOp(Random &rng) {
    // Wants and texts over the letter range edges ('@', 'A', 'Z', '[', '`', 'a', 'z', '{'); a text is
    // often a want in mixed case, padded or with a DNS-SD suffix.
    static constexpr std::array<const char *, 7> wants = {"_rtsp._tcp", "camera", "", "_zz._tcp", "z", "a@[`{", "_Z"};
    const char *want = wants[rng.below(wants.size())];
    std::string s;
    switch (rng.below(5)) {
    case 0: s = serviceType(rng); break;
    case 1: s = hapService(rng); break;
    case 2: s = platform(rng); break;
    case 3: {
        static constexpr char edges[] = "@AZ[`az{.";
        for (uint32_t n = rng.below(8); n > 0; --n) s += edges[rng.below(sizeof edges - 1U)];
        break;
    }
    default:
        s = mixCase(rng, want);
        if (!s.empty() && rng.chance(2)) s.back() = static_cast<char>(s.back() ^ 0x20);
        if (rng.chance(3)) s += rng.chance(2) ? ".LOCAL." : ".";
        s = pad(rng, s);
    }
    const bool none = rng.chance(20);
    const char *text = none ? nullptr : s.c_str();
    check(haus_camera_service_type_is(text, want) == ref_camera_service_type_is(text, want) &&
              haus_camera_service_type_is(text, want) == (!none && camera::serviceTypeIs(s, want)),
          "service type");
    check(haus_camera_name_is(text, want) == ref_camera_name_is(text, want), "name");
    uint32_t ca = 0xA5A5A5A5U, cr = 0xA5A5A5A5U;
    check(haus_camera_hap_service_code(text, &ca) == ref_camera_hap_service_code(text, &cr) && ca == cr, "HAP code");
    static constexpr std::array<uint64_t, 6> edges = {0ULL, 2147483647ULL, 2147483648ULL, 4294967295ULL, 4294967296ULL,
                                                      9999999999ULL};
    std::string digits = std::to_string(rng.chance(3)   ? edges[rng.below(edges.size())]
                                        : rng.chance(2) ? rng.next() % 100000000000ULL
                                                        : rng.next() % 4294967297ULL);
    if (rng.chance(4)) digits.insert(rng.below(static_cast<uint32_t>(digits.size() + 1U)), 1, rng.chance(2) ? '-' : 'x');
    if (rng.chance(5)) digits = std::string(rng.below(3), '0') + digits;
    digits = pad(rng, digits);
    uint32_t na = 0x5A5A5A5AU, nr = 0x5A5A5A5AU;
    check(haus_camera_txt_number(digits.c_str(), &na) == ref_camera_txt_number(digits.c_str(), &nr) && na == nr,
          "TXT number");
    check(!haus_camera_hap_service_code(s.c_str(), nullptr) && !haus_camera_txt_number(digits.c_str(), nullptr),
          "no output, no answer");
    ++gOps;
}

std::array<uint8_t, HAUS_CAP_MASK_BYTES> design(Random &rng) {
    static constexpr std::array<std::array<uint8_t, HAUS_CAP_MASK_BYTES>, 4> known = {{
        HAUS_CAP_DESIGN_NANO_WROOM, HAUS_CAP_DESIGN_NANO_S3, HAUS_CAP_DESIGN_MINI_P4_C5, HAUS_CAP_DESIGN_MINI_P4_C6_H2,
    }};
    std::array<uint8_t, HAUS_CAP_MASK_BYTES> d = known[rng.below(known.size())];
    if (rng.chance(4)) d[HAUS_CAP_CAMERA_LIVE >> 3U] |= static_cast<uint8_t>(1U << (HAUS_CAP_CAMERA_LIVE & 7U));
    if (rng.chance(6))
        for (uint8_t &b : d) b = static_cast<uint8_t>(rng.next());
    return d;
}

std::string txt(Random &rng) {
    static constexpr std::array<const char *, 8> values = {"322", "323", "257", "17", "18", " 18 ", "2147483665", "x"};
    return values[rng.below(values.size())];
}

void advertOp(Random &rng) {
    const std::string type = serviceType(rng);
    const char *matter[] = {"_matterc._udp", "_matterd._udp.local.", "_MATTER._tcp", "_hap._udp", "_hap._tcp"};
    const std::string t = rng.chance(2) ? pad(rng, matter[rng.below(5)]) : type;
    const std::string dt = txt(rng), ci = txt(rng);
    const char *ts = rng.chance(15) ? nullptr : t.c_str();
    const char *ds = rng.chance(4) ? nullptr : dt.c_str();
    const char *cs = rng.chance(4) ? nullptr : ci.c_str();
    const uint32_t a = haus_camera_classify_advert(ts, ds, cs);
    check(a == camera::classifyAdvert(ts, ds, cs) && a == ref_camera_classify_advert(ts, ds, cs), "advert");
    const auto d = design(rng);
    const uint8_t *mask = rng.chance(20) ? nullptr : d.data();
    const bool aa = haus_advert_admissible(mask, ts, ds, cs);
    check(aa == ref_advert_admissible(mask, ts, ds, cs), "advert admission");
    if (mask != nullptr) check(aa == runtime::advertAdmissible(d, ts, ds, cs), "advert admission: C++");
    const unsigned code = rng.below(HAUS_CAP_MAX_CODE + 10U);
    check(haus_design_serves(mask, code) == ref_design_serves(mask, code) &&
              (mask == nullptr || haus_design_serves(mask, code) == runtime::serves(d, code)),
          "design serves");
    ++gOps;
}

bool same(const haus_local_device_t &a, const haus_local_device_t &b) {
    return a.in_use == b.in_use && a.proto == b.proto && a.online == b.online && a.last_on_off == b.last_on_off &&
           a.device_id == b.device_id && prototest::same(a.addr, b.addr) &&
           std::memcmp(a.stable_id, b.stable_id, sizeof a.stable_id) == 0;
}

void admissionPart(Random &rng) {
    haus_local_registry_t a, r;
    haus_local_registry_init(&a);
    ref_local_registry_init(&r);
    haus::protocols::HostRegistry h(HAUS_LOCAL_MAX_DEVICES);
    const haus_net_policy_t p = prototest::policy(rng);
    for (int step = 0; step < 300; ++step, ++gOps) {
        Evidence e;
        fill(rng, e);
        const bool noEvidence = rng.chance(4);
        const haus_camera_evidence_t *ev = noEvidence ? nullptr : &e.ev;
        const auto d = design(rng);
        const uint8_t *mask = rng.chance(25) ? nullptr : d.data();
        const uint32_t id = rng.chance(30) ? 0U : 1U + rng.below(HAUS_LOCAL_MAX_DEVICES + 8U);
        // Skip post-oracle HAUS_PROTO_ESPHOME extension when comparing against retired C11 reference.
        auto rawKind = static_cast<unsigned>(rng.chance(10) ? rng.below(32) : rng.below(20));
        if (rawKind == static_cast<unsigned>(HAUS_PROTO_ESPHOME)) rawKind = static_cast<unsigned>(HAUS_PROTO_WLED_HTTP);
        const auto kind = static_cast<haus_local_proto_t>(rawKind);
        const haus_net_addr_t addr = prototest::address(rng, p.ext_prefix_count > 0U ? p.ext_prefixes[0] : nullptr);
        std::string stable(rng.chance(4) ? rng.below(40) : 1U + rng.below(12), 'x');
        for (char &c : stable) c = static_cast<char>('0' + rng.below(40));
        const char *text = rng.chance(30) ? nullptr : stable.c_str();
        uint32_t sa = 99U, sr = 99U, sh = 99U;
        const bool wantSignals = !rng.chance(5);
        const haus_admit_result_t ra =
            haus_local_registry_admit(&a, &p, mask, id, kind, &addr, text, ev, wantSignals ? &sa : nullptr);
        const haus_admit_result_t rr =
            ref_local_registry_admit(&r, &p, mask, id, kind, &addr, text, ev, wantSignals ? &sr : nullptr);
        check(ra == rr && sa == sr, "admission result and signals");
        if (mask != nullptr && text != nullptr) {
            const haus_admit_result_t rh = runtime::admit(h, p, d, id, kind, addr, stable, ev, sh);
            check(rh == ra && (!wantSignals || sh == sa), "admission: host registry");
        }
        check(a.count == r.count, "count");
        for (size_t i = 0; i < HAUS_LOCAL_MAX_DEVICES; ++i) check(same(a.slots[i], r.slots[i]), "slot");
        if (ra == HAUS_ADMIT_CAMERA_REFUSED) ++gRefused;
        if (ra == HAUS_ADMIT_OK) ++gAdmitted;
        check(haus_camera_refusal(mask, ev) == ref_camera_refusal(mask, ev), "refusal");
    }
    check(haus_local_registry_admit(nullptr, &p, nullptr, 1U, HAUS_PROTO_MQTT, nullptr, "x", nullptr, nullptr) ==
              HAUS_ADMIT_INVALID,
          "null registry");
    // Verify post-oracle HAUS_PROTO_ESPHOME admission directly on C ABI + C++ host registry.
    haus_local_registry_t espReg{};
    haus_local_registry_init(&espReg);
    haus_net_policy_t espPol = haus::net::defaultPolicy();
    const haus_net_addr_t espAddr = haus::net::ipv4(192U, 168U, 1U, 77U, 6053U);
    const std::array<uint8_t, HAUS_CAP_MASK_BYTES> nanoMask = HAUS_CAP_DESIGN_NANO_WROOM;
    uint32_t espSig = 0U;
    check(haus_local_registry_admit(&espReg, &espPol, nanoMask.data(), 1U, HAUS_PROTO_ESPHOME, &espAddr, "foxyir-1",
                                    nullptr, &espSig) == HAUS_ADMIT_OK &&
              espSig == 0U && espReg.count == 1U,
          "ESPHOME admission");
}

} // namespace

int main() {
    check(haus_camera_classify(nullptr) == 0U && ref_camera_classify(nullptr) == 0U, "no evidence");
    for (gSeed = 1; gSeed <= 400; ++gSeed) {
        Random rng{gSeed * 0x9e3779b97f4a7c15ULL + 5U};
        for (int i = 0; i < 400; ++i) classifyOp(rng);
        for (int i = 0; i < 200; ++i) stringOp(rng);
        for (int i = 0; i < 200; ++i) advertOp(rng);
        admissionPart(rng);
    }
    for (int bit = 0; bit < 6; ++bit) check(gSignals[bit] > 0U, "every signal was raised");
    check(gRefused > 0U && gAdmitted > 0U && gDangling > 0U, "every admission path was reached");
    std::printf("admission differential passed: %llu operations; C ABI == C++ == C11 (classifier, adverts, design "
                "masks, registry admission); signals %llu/%llu/%llu/%llu/%llu/%llu, %llu refused, %llu admitted, "
                "%llu dangling lists ignored\n",
                static_cast<unsigned long long>(gOps), static_cast<unsigned long long>(gSignals[0]),
                static_cast<unsigned long long>(gSignals[1]), static_cast<unsigned long long>(gSignals[2]),
                static_cast<unsigned long long>(gSignals[3]), static_cast<unsigned long long>(gSignals[4]),
                static_cast<unsigned long long>(gSignals[5]), static_cast<unsigned long long>(gRefused),
                static_cast<unsigned long long>(gAdmitted), static_cast<unsigned long long>(gDangling));
    return 0;
}
