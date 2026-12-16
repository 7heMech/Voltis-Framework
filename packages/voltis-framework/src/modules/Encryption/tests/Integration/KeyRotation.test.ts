import { describe, expect, test } from "bun:test";

import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { KeyNotFoundError } from "#voltis/modules/Encryption/Errors/KeyNotFoundError";
import { TamperedPayloadError } from "#voltis/modules/Encryption/Errors/TamperedPayloadError";
import { KeyManager } from "#voltis/modules/Encryption/KeyManager";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { TEST_APP_KEY } from "#voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * End-to-end key rotation guard.
 *
 * Rotation is one of this module's primary use cases — operators
 * rotate `APP_KEY` and rely on `APP_PREVIOUS_KEYS` to keep old
 * payloads decryptable. The unit tests cover the lookup primitive
 * (`KeyManager.deriveByKid` — finds-by-kid, wasRotated flag) and
 * the boot wiring (`EncryptionFrameworkModuleBoot` — previous-keys
 * survive the dedup filter and reach the manager), but neither
 * actually rotates between two managers and decrypts a real
 * payload across the boundary. That cross-manager round-trip is
 * what an operator actually does in production after a rotation,
 * so it gets its own integration file.
 *
 * Scenarios pinned here:
 *   - The headline case: encrypt with manager A, decrypt with
 *     manager B (B has A's key as a previous-key). Plaintext
 *     matches; `inspect().value.wasRotated === true`;
 *     `usesCurrentKey()` returns false.
 *   - The failure mode: manager C without A in its previous-keys
 *     list rejects the same token with `KeyNotFoundError` naming
 *     the unknown kid. The Result-returning variant
 *     (`tryDecrypt`) carries the same error shape.
 *   - The counter-case: a current-key payload reports
 *     `wasRotated === false`. Sanity check that the flag flips
 *     correctly per kid rather than being stuck on a literal.
 *   - Rotation × purpose: `forPurpose(...)` payloads round-trip
 *     across rotation. The HKDF info string includes the purpose,
 *     so this catches any future regression that derived the
 *     previous-key purpose differently from the current one.
 *   - Rotation × AAD: AAD-bound payloads round-trip across
 *     rotation when AAD matches, and still throw
 *     `TamperedPayloadError` (not a key-related error) on AAD
 *     mismatch — proves the rotation path doesn't accidentally
 *     bypass AAD verification.
 *   - Rotation × every algorithm: each of the four registered
 *     drivers (AES-256-GCM as default + AES-128-GCM + CBC + ChaCha20)
 *     survives the cross-manager round-trip. Catches any future
 *     driver that accidentally takes a config-derived rather than
 *     payload-derived key length, IV format, or tag length.
 *   - Multiple previous-keys: a B with `previousKeys=[K_A, K_X]`
 *     decrypts payloads from either K_A or K_X. Pins that the
 *     KeyManager's kid lookup walks the full list, not just the
 *     first entry.
 */

// Two additional distinct keys for the rotation scenarios. Both
// are defined locally rather than in the shared fixture file
// because their only use-site is rotation tests; promoting them
// to the shared module would invite reuse for unrelated reasons.
// Each is a real, valid 32-byte base64-prefixed key.
const SECONDARY_TEST_APP_KEY = "base64:WtEN6KOBnA1Q2Y5+iSJRbtJrk9HucW1dCxa1NdL6sJI=";
const TERTIARY_TEST_APP_KEY  = "base64:dDdf6kIQiU+i9bIQAOd3xqzxLeT5T0X3PVfNQVuOcI4=";

describe("Key rotation — end-to-end decrypt across managers", () =>
{
    describe("encrypt under K_A, decrypt under K_B (K_A in previousKeys)", () =>
    {
        test("plaintext round-trips byte-for-byte across the rotation boundary", async () =>
        {
            // Operator narrative: yesterday's app encrypted with
            // K_A. Today they rotated to K_B and moved K_A into
            // APP_PREVIOUS_KEYS. The same payload from yesterday
            // must still decrypt today — the only contract that
            // makes rotation viable for production operators.
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerB = makeEncryptionManager({
                appKey:       SECONDARY_TEST_APP_KEY,
                previousKeys: [TEST_APP_KEY],
            });

            const token = await managerA.encrypt("sensitive payload");
            const decrypted = await managerB.decrypt(token);

            expect(decrypted).toBe("sensitive payload");
        });

        test("inspect() reports wasRotated=true and the kid that originally produced the token", async () =>
        {
            // Operator-visible signal that this particular payload
            // came from a rotated-out key. Userland uses this to
            // implement re-encrypt-on-read flows ("noticed it's
            // rotated, write back under the current key").
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerB = makeEncryptionManager({
                appKey:       SECONDARY_TEST_APP_KEY,
                previousKeys: [TEST_APP_KEY],
            });

            const token = await managerA.encrypt("rotation-aware payload");
            const result = managerB.inspect(token);

            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            expect(result.value.wasRotated).toBe(true);
            // The kid in the envelope is K_A's kid, not K_B's —
            // this is what makes the rotation lookup work in the
            // first place.
            const expectedKidA = KeyManager.parseAppKey(TEST_APP_KEY).kid;
            expect(result.value.usedKid).toBe(expectedKidA);
        });

        test("usesCurrentKey() returns false for a payload encrypted under the rotated-out key", () =>
        {
            // The cheap variant of inspect(...).value.wasRotated
            // for callers that only need the boolean. Same
            // information, no Result unwrap. Pinning both shapes
            // because userland can reach for either, and a
            // regression in one usually means a regression in the
            // other.
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerB = makeEncryptionManager({
                appKey:       SECONDARY_TEST_APP_KEY,
                previousKeys: [TEST_APP_KEY],
            });

            return managerA.encrypt("payload").then((token) =>
            {
                expect(managerB.usesCurrentKey(token)).toBe(false);
            });
        });
    });

    describe("rejection — the producing key is not in previousKeys", () =>
    {
        // Operator forgot to add K_A to APP_PREVIOUS_KEYS during
        // rotation, OR the rotation list ages out and K_A is
        // genuinely gone. Either way, the failure must be visible
        // and named — silently failing or surfacing as
        // TamperedPayloadError would mislead the operator into
        // chasing the wrong cause.

        test("decrypt throws KeyNotFoundError and the error names the missing kid", async () =>
        {
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            // Manager C: a different current key AND a different
            // previous key — neither matches A's kid.
            const managerC = makeEncryptionManager({
                appKey:       TERTIARY_TEST_APP_KEY,
                previousKeys: [SECONDARY_TEST_APP_KEY],
            });

            const token = await managerA.encrypt("orphaned payload");

            let thrown: unknown = null;
            try { await managerC.decrypt(token); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(KeyNotFoundError);
            // The kid carried on the error must be K_A's kid (the
            // one the payload was looking for), not K_C's or any
            // of the keys C does know about — otherwise an
            // operator can't grep their secret store for the
            // missing key value.
            const expectedKidA = KeyManager.parseAppKey(TEST_APP_KEY).kid;
            expect((thrown as KeyNotFoundError).kid).toBe(expectedKidA);
        });

        test("tryDecrypt returns Result.error(KeyNotFoundError) — same shape, no throw", async () =>
        {
            // The Result-returning variant is the documented path
            // for iterating over rows where some may have been
            // encrypted under a key that's genuinely gone. Pin
            // that the error class is the same one a `decrypt`
            // call would have thrown; a regression that returned
            // a generic Error here would break the documented
            // userland pattern of `if (result.error instanceof
            // KeyNotFoundError) { ... }`.
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerC = makeEncryptionManager({
                appKey:       TERTIARY_TEST_APP_KEY,
                previousKeys: [SECONDARY_TEST_APP_KEY],
            });

            const token = await managerA.encrypt("orphaned payload");
            const result = await managerC.tryDecrypt(token);

            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(KeyNotFoundError);
        });
    });

    describe("counter-case — a current-key payload reports wasRotated=false", () =>
    {
        test("inspect() and usesCurrentKey() correctly identify a current-key payload as not-rotated", async () =>
        {
            // The flag must FLIP per kid, not be stuck on a
            // literal. Without this counter-case, a regression
            // that hardcoded `wasRotated: true` would pass every
            // other test in this file (every other test in this
            // file *expects* wasRotated to be true).
            const manager = makeEncryptionManager({
                appKey:       TEST_APP_KEY,
                previousKeys: [SECONDARY_TEST_APP_KEY],
            });

            const token = await manager.encrypt("fresh payload");
            const result = manager.inspect(token);

            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            expect(result.value.wasRotated).toBe(false);
            expect(manager.usesCurrentKey(token)).toBe(true);
        });
    });

    describe("rotation interacts correctly with purpose-bound payloads", () =>
    {
        test("a forPurpose(...) payload encrypted under K_A decrypts under K_B with wasRotated=true", async () =>
        {
            // Purpose-bound payloads derive a different HKDF key
            // (info string includes "purpose:<value>"). Rotation
            // must apply the same derivation under the previous
            // root key, otherwise the derived bytes diverge and
            // auth-tag verification fails. This catches any
            // future regression where the previous-key derivation
            // path takes a different info string than the
            // current-key path.
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerB = makeEncryptionManager({
                appKey:       SECONDARY_TEST_APP_KEY,
                previousKeys: [TEST_APP_KEY],
            });

            const token = await managerA.forPurpose("session").encrypt("user-data");
            // Decrypt site MUST specify the same purpose as the
            // encrypt site — the framework enforces this as a
            // strict binding contract (the AAD includes the
            // purpose byte string, so a default-purpose decrypt
            // of a purpose-bound payload would fail
            // authentication). The point of this test is that
            // the purpose match still works *across rotation* —
            // not that the framework is lenient about purpose.
            const decrypted = await managerB.forPurpose("session").decrypt(token);
            expect(decrypted).toBe("user-data");

            const result = managerB.inspect(token);
            if (result.ok === false) throw new Error("unreachable");
            expect(result.value.wasRotated).toBe(true);
            expect(result.value.purpose).toBe("session");
        });
    });

    describe("rotation interacts correctly with caller-supplied AAD", () =>
    {
        test("an AAD-bound payload encrypted under K_A decrypts under K_B when AAD matches", async () =>
        {
            // The combo "rotated key + AAD" is the path most
            // likely to silently break if rotation accidentally
            // routed through a different derivation that didn't
            // know about AAD. Pin the happy path explicitly.
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerB = makeEncryptionManager({
                appKey:       SECONDARY_TEST_APP_KEY,
                previousKeys: [TEST_APP_KEY],
            });

            const token = await managerA.encrypt("row data", { aad: "row:42" });
            const decrypted = await managerB.decrypt(token, { aad: "row:42" });

            expect(decrypted).toBe("row data");
        });

        test("an AAD mismatch on a rotated-out-key payload still throws TamperedPayloadError, not a key error", async () =>
        {
            // The rotation path must not become a backdoor that
            // bypasses AAD verification. The error shape on AAD
            // mismatch must be identical regardless of whether
            // the decrypting key was current or rotated — same
            // class, same opaque message, no oracle. A regression
            // that surfaced (say) `KeyNotFoundError` here would
            // discriminate between the two paths and leak
            // information.
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerB = makeEncryptionManager({
                appKey:       SECONDARY_TEST_APP_KEY,
                previousKeys: [TEST_APP_KEY],
            });

            const token = await managerA.encrypt("row data", { aad: "row:42" });

            let thrown: unknown = null;
            try { await managerB.decrypt(token, { aad: "row:99" }); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
        });
    });

    describe("rotation works across every registered driver", () =>
    {
        // The headline case above exercises AES-256-GCM (the
        // default). The three tests below pin the other three
        // drivers so a future regression in any one driver's
        // payload-derived parameter handling (tag length, IV
        // format, MAC algorithm) doesn't slip past unnoticed.

        const buildPair = (algorithm: EncryptionAlgorithm): { managerA: EncryptionManager; managerB: EncryptionManager } =>
        {
            return {
                managerA: makeEncryptionManager({ appKey: TEST_APP_KEY, defaultAlgorithm: algorithm }),
                managerB: makeEncryptionManager({
                    appKey:           SECONDARY_TEST_APP_KEY,
                    previousKeys:     [TEST_APP_KEY],
                    defaultAlgorithm: algorithm,
                }),
            };
        };

        test("AES-128-GCM payload from K_A decrypts via K_B-with-K_A-as-previous-key", async () =>
        {
            const { managerA, managerB } = buildPair(EncryptionAlgorithm.Aes128Gcm);
            const token = await managerA.encrypt("aes-128-gcm payload");
            expect(await managerB.decrypt(token)).toBe("aes-128-gcm payload");
        });

        test("ChaCha20-Poly1305 payload from K_A decrypts via K_B-with-K_A-as-previous-key", async () =>
        {
            const { managerA, managerB } = buildPair(EncryptionAlgorithm.ChaCha20Poly1305);
            const token = await managerA.encrypt("chacha20 payload");
            expect(await managerB.decrypt(token)).toBe("chacha20 payload");
        });

        test("AES-256-CBC payload from K_A decrypts via K_B-with-K_A-as-previous-key (encrypt-then-MAC verify-then-decrypt path)", async () =>
        {
            // CBC routes through two HKDF sub-derivations (one
            // for the AES sub-key, one for the HMAC sub-key) on
            // top of the per-purpose derivation. That extra layer
            // is the most likely place for a rotation-path
            // regression — pin it explicitly.
            const { managerA, managerB } = buildPair(EncryptionAlgorithm.Aes256Cbc);
            const token = await managerA.encrypt("cbc payload");
            expect(await managerB.decrypt(token)).toBe("cbc payload");
        });
    });

    describe("multiple previous keys in the rotation list", () =>
    {
        test("a manager with previousKeys=[K_A, K_X] decrypts payloads from either entry — the lookup walks the full list", async () =>
        {
            // Real-world rotation accumulates previous keys over
            // time. The kid lookup is O(1) (Map.get), but a
            // regression that accidentally only checked the FIRST
            // entry would still pass every other test in this
            // file (each uses a single previous-key list). Pin
            // that both entries in a multi-entry list resolve.
            const managerA = makeEncryptionManager({ appKey: TEST_APP_KEY });
            const managerX = makeEncryptionManager({ appKey: SECONDARY_TEST_APP_KEY });
            const managerB = makeEncryptionManager({
                appKey:       TERTIARY_TEST_APP_KEY,
                previousKeys: [TEST_APP_KEY, SECONDARY_TEST_APP_KEY],
            });

            const tokenFromA = await managerA.encrypt("from A");
            const tokenFromX = await managerX.encrypt("from X");

            expect(await managerB.decrypt(tokenFromA)).toBe("from A");
            expect(await managerB.decrypt(tokenFromX)).toBe("from X");
        });
    });
});
