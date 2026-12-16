/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Differential test of HomeKit pairing cryptography (src/pairing over the OpenSSL adapter) against
 * the retired host backend and the retired ESP curve code; SRP also against fast-srp-hap's known
 * answers. The deliberate differences are counted, never assumed.
 */

#include "pairing/keys.hpp"
#include "pairing/srp.hpp"

int main() {
    using namespace pairingtest;
    Random rng{0x5DEECE66DULL};
    Stats st;
    srpKats(st);
    for (int i = 0; i < 600; ++i) {
        hashOp(rng, st);
        aeadOp(rng, st);
    }
    for (int i = 0; i < 400; ++i) curveOp(rng, st);
    for (int i = 0; i < 20; ++i) smallKeyOp(rng, st);
    for (int i = 0; i < 20; ++i) keygenOp(st);
    for (int i = 0; i < 40; ++i) srpOp(rng, st, i % 2 == 0);
    for (int i = 0; i < 6; ++i) srpRangeOp(rng, st);
    const auto &c = st.corrections;
    std::printf("pairing differential passed: %u SRP known answers (fast-srp-hap); %u exchanges with the old "
                "backend in both roles (%u wrong codes, %u forged proofs refused); %u SHA-512, %u HKDF, %u AEAD "
                "(%u tampered) cases; %u X25519 and %u Ed25519 cases agree with both old backends (%u forgeries "
                "refused); %u key pairs. Corrections: %u long HKDF outputs, %u empty HKDF keys, %u small-order "
                "keys, %u out-of-range SRP values, %u keys left after a refused proof\n",
                st.katsSrp, st.interop, st.wrongPins, st.badProofs, st.hashes, st.kdfs, st.aeads, st.tampered, st.dh,
                st.sigs, st.forged, st.keygens, c.longOutputs, c.emptyKeys, c.smallKeys, c.outOfRange,
                c.keysAfterRefusal);
    return 0;
}
