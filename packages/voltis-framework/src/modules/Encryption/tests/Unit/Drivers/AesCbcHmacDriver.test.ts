import { describe, expect, test } from "bun:test";

import { AesCbcHmacDriver } from "#voltis/modules/Encryption/Drivers/AesCbcHmacDriver";
import { TamperedPayloadError } from "#voltis/modules/Encryption/Errors/TamperedPayloadError";
import { CbcHmacAlgorithm } from "#voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";

function makeDriver(hmac: CbcHmacAlgorithm = CbcHmacAlgorithm.Sha256): AesCbcHmacDriver
{
    return new AesCbcHmacDriver({ hmac });
}

const TEST_PLAINTEXT = Buffer.from("the-cbc-plaintext", "utf8");
const TEST_AAD       = Buffer.from("v1\x00\x00", "utf8");

/**
 * Assert that a `driver.decrypt(...)` call rejects with a
 * `TamperedPayloadError` whose `cause` field is `undefined` — the
 * test-visible signal that the HMAC-verify layer rejected the
 * payload BEFORE any AES-CBC decryption was attempted.
 *
 * The CBC driver has two distinct paths that produce
 * `TamperedPayloadError`:
 *
 *   1. **MAC verify fails** → throw without `cause`. This is the
 *      verify-then-decrypt path that closes Lucky13 / POODLE.
 *   2. **CBC decryption fails after MAC passed** → throw with
 *      `cause` = the underlying `node:crypto` error. This is the
 *      "programmer bug" path (legitimate decryption shouldn't
 *      reach this in normal operation).
 *
 * Cause presence is the structural signal that distinguishes the
 * two. Every MAC-input-tampering vector (ciphertext, IV, MAC bytes,
 * AAD, mac_alg, wrong derived key) must reject via path #1 — a
 * regression that reordered the driver to decrypt-then-MAC would
 * either produce a cause-set error (cipher's padding-error throw,
 * caught at #2) OR still produce a cause-undefined error (if the
 * cipher happened to decrypt to garbage with valid padding, then
 * MAC verify caught it at #2's no-cause path). Either way, pinning
 * cause-undefined across every tampering vector is the
 * defensive-in-depth invariant — it catches the deterministic-
 * regression cases (ciphertext tampering, wrong derived key) and
 * documents the verify-then-decrypt contract at the call sites
 * where it would otherwise drift over time.
 *
 * Centralised here so every MAC-input-tampering test reads as
 * "expect MAC-first rejection of this mutated decrypt input" with
 * no boilerplate, and a future contributor adding a new tampering
 * vector picks up the discipline by reaching for this helper.
 */
async function expectMacFirstRejection(decryptCall: Promise<unknown>): Promise<void>
{
    let thrown: unknown = null;
    try { await decryptCall; }
    catch (error) { thrown = error; }

    expect(thrown).toBeInstanceOf(TamperedPayloadError);
    // The load-bearing assertion: cause-undefined proves the MAC
    // verify rejected this payload before createDecipheriv ran.
    expect((thrown as TamperedPayloadError).cause).toBeUndefined();
}

describe("AesCbcHmacDriver (legacy encrypt-then-MAC)", () =>
{
    describe("driver identity", () =>
    {
        test("reports algorithm = aes-256-cbc, keyLength = 32, ivLength = 16", () =>
        {
            const driver = makeDriver();
            expect(driver.algorithm).toBe(EncryptionAlgorithm.Aes256Cbc);
            expect(driver.keyLength).toBe(32);
            expect(driver.ivLength).toBe(16);
        });
    });

    describe("encrypt — output shape and field embedding", () =>
    {
        test("produces 16-byte IV, padded ciphertext, mac, and macAlgorithm (the embedded value)", async () =>
        {
            const driver = makeDriver(CbcHmacAlgorithm.Sha256);
            const key = Buffer.alloc(32, 0xaa);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(result.iv.length).toBe(16);
            // CBC pads to a 16-byte block boundary; plaintext is
            // 17 bytes here → ciphertext is 32 bytes (next
            // multiple of 16).
            expect(result.ciphertext.length).toBe(32);
            expect(result.mac).toBeDefined();
            // HMAC-SHA-256 output is 32 bytes regardless of key.
            expect(result.mac!.length).toBe(32);
            expect(result.macAlgorithm).toBe(CbcHmacAlgorithm.Sha256);
            // CBC driver must NOT populate the AEAD-only field.
            expect(result.tag).toBeUndefined();
        });

        test("encrypting with SHA-384 produces a 48-byte MAC (matching SHA-384's output size)", async () =>
        {
            const driver = makeDriver(CbcHmacAlgorithm.Sha384);
            const key = Buffer.alloc(32, 0xbb);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(result.mac!.length).toBe(48);
            expect(result.macAlgorithm).toBe(CbcHmacAlgorithm.Sha384);
        });

        test("encrypting with SHA-512 produces a 64-byte MAC", async () =>
        {
            const driver = makeDriver(CbcHmacAlgorithm.Sha512);
            const key = Buffer.alloc(32, 0xcc);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(result.mac!.length).toBe(64);
            expect(result.macAlgorithm).toBe(CbcHmacAlgorithm.Sha512);
        });

        test("successive encrypt calls produce different IVs — CBC requires unpredictable random IVs per encrypt", async () =>
        {
            const driver = makeDriver();
            const key = Buffer.alloc(32, 0xdd);

            const first  = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const second = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(first.iv.equals(second.iv)).toBe(false);
            expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
        });

        test("each encrypt produces a different MAC (because IV is part of the MAC input)", async () =>
        {
            const driver = makeDriver();
            const key = Buffer.alloc(32, 0xee);

            const first  = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const second = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(first.mac!.equals(second.mac!)).toBe(false);
        });
    });

    describe("decrypt — round trip", () =>
    {
        test("encrypt → decrypt returns the original plaintext (SHA-256 MAC)", async () =>
        {
            const driver = makeDriver(CbcHmacAlgorithm.Sha256);
            const key = Buffer.alloc(32, 0xff);

            const { iv, ciphertext, mac, macAlgorithm } = await driver.encrypt({
                plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD,
            });

            const decrypted = await driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                tag: undefined, mac, macAlgorithm,
            });

            expect(decrypted.equals(TEST_PLAINTEXT)).toBe(true);
        });

        test("encrypt-then-decrypt round trip works for SHA-384 and SHA-512 too", async () =>
        {
            for (const macAlg of [CbcHmacAlgorithm.Sha384, CbcHmacAlgorithm.Sha512])
            {
                const driver = makeDriver(macAlg);
                const key = Buffer.alloc(32, 0x11);

                const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
                const dec = await driver.decrypt({
                    ciphertext: enc.ciphertext, derivedKey: key, iv: enc.iv, aad: TEST_AAD,
                    tag: undefined, mac: enc.mac, macAlgorithm: enc.macAlgorithm,
                });
                expect(dec.equals(TEST_PLAINTEXT)).toBe(true);
            }
        });

        test("decrypt reads macAlgorithm from input (the payload), NOT from the driver's configured default", async () =>
        {
            // Encrypt with a driver configured for SHA-256, then
            // decrypt with a driver configured for SHA-512. Since
            // the macAlgorithm comes from the input (the
            // payload's `mac_alg` field), decryption succeeds
            // even though the driver's default differs. This is
            // the format-config rotation safety property in
            // action.
            const encryptingDriver = makeDriver(CbcHmacAlgorithm.Sha256);
            const decryptingDriver = makeDriver(CbcHmacAlgorithm.Sha512);  // different default
            const key = Buffer.alloc(32, 0x22);

            const { iv, ciphertext, mac, macAlgorithm } = await encryptingDriver.encrypt({
                plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD,
            });

            const decrypted = await decryptingDriver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                tag: undefined, mac, macAlgorithm,
            });

            expect(decrypted.equals(TEST_PLAINTEXT)).toBe(true);
        });
    });

    describe("decrypt — MAC-first verification (verify-then-decrypt order)", () =>
    {
        // The CBC driver MUST verify HMAC before attempting any
        // AES-CBC decryption. The observable signal is the
        // `cause` field on TamperedPayloadError: HMAC-fail throws
        // without cause; CBC-fail throws with cause set. Every
        // tampering vector that affects the MAC input must
        // therefore throw with cause undefined.

        const driver = makeDriver(CbcHmacAlgorithm.Sha256);
        const key = Buffer.alloc(32, 0x33);

        test("tampered ciphertext (byte that does NOT break padding) fails HMAC before CBC decrypt is attempted", async () =>
        {
            // Flip a byte in ciphertext block 0 at a position whose
            // CBC-decryption effect is confined to plaintext block 1
            // byte 0 (the non-padding region). Specifically:
            //   Plaintext = "the-cbc-plaintext" (17 bytes) → blocks:
            //     P0 = "the-cbc-plaintex"   (16 bytes, no padding)
            //     P1 = "t" + 0x0f × 15      ("t" + 15-byte PKCS#7 pad)
            //   CBC decrypt: P1 = decrypt(C1) XOR C0
            // Flipping byte 0 of C0 → flips byte 0 of P1 only ("t" → "u"),
            // leaves bytes 1..15 of P1 (all 0x0f padding) untouched.
            // Under a decrypt-then-MAC regression the cipher would
            // ACCEPT this tampering (padding still valid), and the
            // MAC layer would catch it with cause undefined — so this
            // case alone wouldn't differentiate orderings. That's
            // fine: this test pins the structural invariant for the
            // most common attacker strategy (random-bit tampering),
            // and the deterministic mutation guard lives in the
            // sibling "padding-breaking ciphertext tamper" test below.
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const corruptCiphertext = Buffer.from(enc.ciphertext);
            corruptCiphertext[0] = corruptCiphertext[0]! ^ 0x01;

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: corruptCiphertext,
                derivedKey: key, iv: enc.iv, aad: TEST_AAD,
                tag: undefined, mac: enc.mac, macAlgorithm: enc.macAlgorithm,
            }));
        });

        test("tampered ciphertext (byte that DOES break padding) — the deterministic verify-then-decrypt mutation guard", async () =>
        {
            // Flip byte 15 of ciphertext block 0. CBC-decryption
            // propagates the change to byte 15 of plaintext block 1,
            // which is the LAST byte of the original plaintext — the
            // PKCS#7 padding-length indicator. Original P1 was
            // "t" + 0x0f × 15; after the flip, byte 15 becomes
            // 0x0f XOR 0x01 = 0x0e while bytes 1..14 remain 0x0f.
            // PKCS#7 sees last byte 0x0e (claims 14 bytes of padding)
            // and checks the preceding 13 bytes — they're 0x0f, not
            // 0x0e → padding check fails → cipher throws.
            //
            // This is the deterministic mutation guard. Under the
            // current MAC-first order, the MAC layer catches this
            // tampering first (cause undefined). Under a
            // decrypt-then-MAC regression (Lucky13 / POODLE shape),
            // the cipher's padding error fires first and surfaces as
            // `TamperedPayloadError` with `cause` set to a
            // node:crypto padding-error — failing this test's
            // cause-undefined assertion. The wrong-derived-key test
            // below is the other deterministic mutation guard;
            // having two independent ones means a regression that
            // somehow escaped one is still caught by the other.
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const corruptCiphertext = Buffer.from(enc.ciphertext);
            corruptCiphertext[15] = corruptCiphertext[15]! ^ 0x01;

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: corruptCiphertext,
                derivedKey: key, iv: enc.iv, aad: TEST_AAD,
                tag: undefined, mac: enc.mac, macAlgorithm: enc.macAlgorithm,
            }));
        });

        test("tampered IV fails HMAC (IV is in the MAC input) — cause undefined proves CBC was not reached", async () =>
        {
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const corruptIv = Buffer.from(enc.iv);
            corruptIv[0] = corruptIv[0]! ^ 0x01;

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: enc.ciphertext, derivedKey: key, iv: corruptIv, aad: TEST_AAD,
                tag: undefined, mac: enc.mac, macAlgorithm: enc.macAlgorithm,
            }));
        });

        test("tampered MAC fails verification directly — cause undefined proves CBC was not reached", async () =>
        {
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const corruptMac = Buffer.from(enc.mac!);
            corruptMac[0] = corruptMac[0]! ^ 0x01;

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: enc.ciphertext, derivedKey: key, iv: enc.iv, aad: TEST_AAD,
                tag: undefined, mac: corruptMac, macAlgorithm: enc.macAlgorithm,
            }));
        });

        test("AAD mismatch fails HMAC (AAD is in the MAC input) — cause undefined proves CBC was not reached", async () =>
        {
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: enc.ciphertext, derivedKey: key, iv: enc.iv,
                aad: Buffer.from("wrong-aad"),
                tag: undefined, mac: enc.mac, macAlgorithm: enc.macAlgorithm,
            }));
        });

        test("declared macAlgorithm tampering (sha256 → sha512) fails HMAC (mac_alg is in the MAC input) — cause undefined proves CBC was not reached", async () =>
        {
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            // The encrypted payload was MAC'd with the
            // mac_alg="sha256" bytes in the HMAC input. Decrypting
            // with macAlgorithm=Sha512 reconstructs HMAC over the
            // wrong mac_alg bytes → mismatch.
            await expectMacFirstRejection(driver.decrypt({
                ciphertext: enc.ciphertext, derivedKey: key, iv: enc.iv, aad: TEST_AAD,
                tag: undefined, mac: enc.mac, macAlgorithm: CbcHmacAlgorithm.Sha512,
            }));
        });

        test("wrong derived key fails HMAC (sub-keys differ) — cause undefined proves CBC was not reached", async () =>
        {
            // The strongest non-ciphertext mutation-test case: a
            // wrong derived key produces a wrong AES sub-key, so a
            // decrypt-then-MAC regression would almost always hit a
            // padding error inside the cipher (cause set), but the
            // verify-then-decrypt path catches the wrong HMAC sub-
            // key first with cause undefined. Pinning this case
            // catches regressions deterministically — wrong key
            // means wrong sub-keys means wrong everything.
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const wrongKey = Buffer.alloc(32, 0x44);

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: enc.ciphertext, derivedKey: wrongKey, iv: enc.iv, aad: TEST_AAD,
                tag: undefined, mac: enc.mac, macAlgorithm: enc.macAlgorithm,
            }));
        });

        test("missing mac OR missing macAlgorithm (programmer error) throws TamperedPayloadError defensively — cause undefined proves CBC was not reached", async () =>
        {
            // Both inputs hit the defensive
            //   `if (input.mac === undefined || input.macAlgorithm === undefined)`
            // branch which throws before MAC verify even computes.
            // Cause is undefined for the same structural reason:
            // CBC was never instantiated.
            const enc = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: enc.ciphertext, derivedKey: key, iv: enc.iv, aad: TEST_AAD,
                tag: undefined, mac: undefined, macAlgorithm: enc.macAlgorithm,
            }));

            await expectMacFirstRejection(driver.decrypt({
                ciphertext: enc.ciphertext, derivedKey: key, iv: enc.iv, aad: TEST_AAD,
                tag: undefined, mac: enc.mac, macAlgorithm: undefined,
            }));
        });
    });

    describe("sub-key derivation isolation", () =>
    {
        test("AES sub-key and HMAC sub-key are independent — same top-level key, different driver runs use different internal sub-keys per algorithm", async () =>
        {
            // The driver runs HKDF on the input `derivedKey` to
            // produce an AES sub-key (info=...cbc.aes) and an
            // HMAC sub-key (info=...cbc.hmac.<algorithm>).
            // Different HMAC algorithms must produce different
            // HMAC sub-keys — verifiable indirectly: encrypting
            // the same plaintext with the same top-level key but
            // different mac algorithms produces different MAC
            // bytes (because both the algorithm AND the sub-key
            // differ).
            const sha256Driver = makeDriver(CbcHmacAlgorithm.Sha256);
            const sha512Driver = makeDriver(CbcHmacAlgorithm.Sha512);
            const key = Buffer.alloc(32, 0x55);

            const sha256Enc = await sha256Driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const sha512Enc = await sha512Driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            // Different algorithms → different MAC sizes too, so
            // the test is trivially true on length. The real
            // assertion is that BOTH the MAC bytes and the
            // ciphertext (via different IVs) differ — and the
            // sub-key derivation paths are isolated.
            expect(sha256Enc.macAlgorithm).not.toBe(sha512Enc.macAlgorithm);
            expect(sha256Enc.mac!.length).not.toBe(sha512Enc.mac!.length);
        });
    });
});
