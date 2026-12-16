import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";
import { InvalidPayloadError } from "#voltis/modules/Encryption/Errors/InvalidPayloadError";
import { TamperedPayloadError } from "#voltis/modules/Encryption/Errors/TamperedPayloadError";
import { resetGlobalEncryptionManager } from "#voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "#voltis/modules/Encryption/Lockbox";
import { PayloadSerializer } from "#voltis/modules/Encryption/PayloadSerializer";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * Re-encode a JSON envelope object back into the base64url-wrapped
 * transport-token format. Used by every tampering helper below so
 * the mutation is identical to what an on-the-wire attacker could
 * actually produce — same outer encoding, same field layout, only
 * the targeted bytes change.
 */
function reencodeEnvelopeAsToken(envelope: Record<string, unknown>): string
{
    return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
}

function decodeTokenToEnvelope(token: string): Record<string, unknown>
{
    const innerJson = Buffer.from(token, "base64url").toString("utf8");
    return JSON.parse(innerJson) as Record<string, unknown>;
}

/**
 * Flip one bit of the first byte of a base64url-encoded binary
 * field on the envelope. Decodes the field bytes, XORs the first
 * byte with 0x01, re-encodes. Guaranteed to produce a different
 * byte sequence — unlike "flip the last base64url character",
 * which can be a no-op when the field byte-length is not a
 * multiple of 3 (the trailing base64url char then encodes some
 * padding-zero bits that decoders normalise away).
 */
function flipFirstByteOfField(token: string, fieldName: string): string
{
    const envelope = decodeTokenToEnvelope(token);
    const original = envelope[fieldName];
    if (typeof original !== "string" || original.length === 0)
    {
        throw new Error(`flipFirstByteOfField: field '${fieldName}' is not a non-empty string`);
    }
    const bytes = Buffer.from(original, "base64url");
    bytes[0] = bytes[0]! ^ 0x01;
    envelope[fieldName] = bytes.toString("base64url");
    return reencodeEnvelopeAsToken(envelope);
}

/**
 * Replace a string field on the envelope with a different string
 * value. Used to swap the `mac_alg` field to a different
 * (still-valid) HMAC name, simulating an attacker who flipped the
 * declared MAC algorithm.
 */
function replaceField(token: string, fieldName: string, newValue: string): string
{
    const envelope = decodeTokenToEnvelope(token);
    envelope[fieldName] = newValue;
    return reencodeEnvelopeAsToken(envelope);
}

/**
 * Replace a base64url-encoded binary field on the envelope with a
 * different byte sequence. Used for tampering tests that need to
 * inject a specific byte length (e.g. truncated-tag forgery cases)
 * rather than just flipping bits in the existing value.
 */
function replaceFieldWithBuffer(token: string, fieldName: string, newBytes: Buffer): string
{
    const envelope = decodeTokenToEnvelope(token);
    envelope[fieldName] = newBytes.toString("base64url");
    return reencodeEnvelopeAsToken(envelope);
}

describe("Encryption authentication contract — verify-then-decrypt, no oracle via thrown error", () =>
{
    let manager: EncryptionManager;

    beforeEach(() =>
    {
        manager = makeEncryptionManager();
        Lockbox.bind(manager);
    });

    afterEach(() =>
    {
        resetGlobalEncryptionManager();
    });

    describe("AEAD drivers — authentication is atomic inside the cipher's final()", () =>
    {
        // Every AEAD driver dispatches through the same code path:
        // `cipher.update(...)` produces plaintext bytes that are
        // only `Buffer.concat`'d into the return value AFTER
        // `cipher.final()` verifies the auth tag. If `final()`
        // throws, the bytes from `update()` are dropped on the
        // stack with no reference held — they never escape the
        // driver. These tests pin every shape of tampering that
        // could try to coax plaintext out of an AEAD decrypt.

        const aeadAlgorithms = [
            EncryptionAlgorithm.Aes256Gcm,
            EncryptionAlgorithm.Aes128Gcm,
            EncryptionAlgorithm.ChaCha20Poly1305,
        ] as const;

        for (const algorithm of aeadAlgorithms)
        {
            test(`[${algorithm}] flipping the ciphertext (data field) throws TamperedPayloadError with no plaintext leak`, async () =>
            {
                const plaintext = "secret-do-not-leak";
                const token = await manager.forDriver(algorithm).encrypt(plaintext);
                const tampered = flipFirstByteOfField(token, "data");

                let thrown: unknown = null;
                try { await manager.decrypt(tampered); }
                catch (error) { thrown = error; }

                expect(thrown).toBeInstanceOf(TamperedPayloadError);
                const tamperedError = thrown as TamperedPayloadError;
                expect(tamperedError.algorithm).toBe(algorithm);
                // The error message must not contain the plaintext —
                // surfacing even one byte would be an oracle.
                expect(tamperedError.message).not.toContain(plaintext);
            });

            test(`[${algorithm}] flipping the auth tag throws TamperedPayloadError (cipher rejects the tag)`, async () =>
            {
                const token = await manager.forDriver(algorithm).encrypt("payload");
                const tampered = flipFirstByteOfField(token, "tag");

                await expect(manager.decrypt(tampered)).rejects.toBeInstanceOf(TamperedPayloadError);
            });

            test(`[${algorithm}] flipping the IV throws TamperedPayloadError (IV is bound into the auth tag)`, async () =>
            {
                const token = await manager.forDriver(algorithm).encrypt("payload");
                const tampered = flipFirstByteOfField(token, "iv");

                await expect(manager.decrypt(tampered)).rejects.toBeInstanceOf(TamperedPayloadError);
            });

            test(`[${algorithm}] caller-AAD mismatch throws TamperedPayloadError (AAD is bound into the auth tag)`, async () =>
            {
                const token = await manager.forDriver(algorithm).encrypt("payload", { aad: "user:1" });

                await expect(manager.decrypt(token, { aad: "user:2" })).rejects.toBeInstanceOf(TamperedPayloadError);
            });

            test(`[${algorithm}] truncated-tag forgery is rejected — a 4-byte tag must NOT give the attacker 2⁻³² forgery odds`, async () =>
            {
                // The canonical short-tag forgery attack: replace
                // the envelope's `tag` field with a 4-byte buffer.
                // Without a length floor in the AEAD decrypt path,
                // the cipher would happily verify a 4-byte tag and
                // accept ~1 in 2³² forged payloads. This case
                // applies to every AEAD driver — the contract is
                // "structurally-undersized tags never reach the
                // cipher in a way that lowers the forgery bar".
                //
                // The rejection comes from PayloadSerializer's
                // structural defence-in-depth check, surfacing as
                // EncryptionError (the family base). The exact
                // subclass — InvalidPayloadError from the serializer
                // vs TamperedPayloadError from the driver backstop —
                // is layer-specific and pinned in unit tests; this
                // integration case asserts only the cross-driver
                // contract.
                const plaintext = "secret-must-not-leak";
                const token = await manager.forDriver(algorithm).encrypt(plaintext);
                const forged = replaceFieldWithBuffer(token, "tag", Buffer.alloc(4, 0xaa));

                let thrown: unknown = null;
                try { await manager.decrypt(forged); }
                catch (error) { thrown = error; }

                expect(thrown).toBeInstanceOf(EncryptionError);
                // No plaintext leak — same oracle-prevention bar as
                // the other tampering cases above.
                expect((thrown as Error).message).not.toContain(plaintext);
            });
        }
    });

    describe("CBC driver — verify-MAC-then-decrypt order proven by absence of `cause`", () =>
    {
        // The CBC driver throws `TamperedPayloadError` from two
        // distinct paths:
        //
        //   1. MAC verification fails → throw WITHOUT a cause.
        //   2. CBC decryption fails after MAC passed → throw WITH
        //      cause = the underlying node:crypto error.
        //
        // The presence/absence of `cause` is the observable signal
        // that proves which path fired. For an attacker tampering
        // any field that's bound into the MAC input (mac_alg, iv,
        // ciphertext, aad), the MAC fails first and decryption is
        // never reached — meaning `cause === undefined`. This is
        // the textbook encrypt-then-MAC / verify-then-decrypt
        // order, the order that closes Lucky13, POODLE, and the
        // original Bleichenbacher CBC padding oracle.

        async function encryptUnderCbc(value: string, options?: { aad?: string }): Promise<string>
        {
            return await manager.forDriver(EncryptionAlgorithm.Aes256Cbc).encrypt(value, options);
        }

        test("flipping the ciphertext (data field) fails MAC verification BEFORE any CBC decryption is attempted", async () =>
        {
            const token = await encryptUnderCbc("payload");
            const tampered = flipFirstByteOfField(token, "data");

            let thrown: unknown = null;
            try { await manager.decrypt(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            // `cause === undefined` is the proof that the MAC check
            // fired before `createDecipheriv` was called. If
            // decryption had been attempted, the driver would have
            // wrapped a node:crypto padding error as `cause`.
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });

        test("flipping the MAC field fails verification with no CBC decryption attempt (cause is undefined)", async () =>
        {
            const token = await encryptUnderCbc("payload");
            const tampered = flipFirstByteOfField(token, "mac");

            let thrown: unknown = null;
            try { await manager.decrypt(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });

        test("flipping the IV fails MAC verification — IV is in the MAC input alongside ciphertext", async () =>
        {
            const token = await encryptUnderCbc("payload");
            const tampered = flipFirstByteOfField(token, "iv");

            let thrown: unknown = null;
            try { await manager.decrypt(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });

        test("tampering mac_alg from sha256 to sha512 fails MAC verification — mac_alg is in the MAC input", async () =>
        {
            const token = await encryptUnderCbc("payload");
            const tampered = replaceField(token, "mac_alg", "sha512");

            let thrown: unknown = null;
            try { await manager.decrypt(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });

        test("caller-AAD mismatch fails MAC verification — AAD is in the MAC input", async () =>
        {
            const token = await encryptUnderCbc("payload", { aad: "user:1" });

            let thrown: unknown = null;
            try { await manager.decrypt(token, { aad: "user:2" }); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });
    });

    describe("error opacity — TamperedPayloadError discloses no field-discriminating detail", () =>
    {
        // The error class, code, name, and message must look
        // IDENTICAL regardless of which authenticated field the
        // attacker tampered with. Surfacing "the MAC failed" vs
        // "the AAD failed" vs "the ciphertext failed" would create
        // a discriminating oracle that lets an attacker narrow
        // down what they tampered with.

        test("AAD mismatch and ciphertext tampering produce structurally identical TamperedPayloadErrors", async () =>
        {
            const token = await manager.encrypt("payload", { aad: "user:1" });

            let aadError: TamperedPayloadError | null = null;
            try { await manager.decrypt(token, { aad: "user:2" }); }
            catch (error) { aadError = error as TamperedPayloadError; }

            let ciphertextError: TamperedPayloadError | null = null;
            try { await manager.decrypt(flipFirstByteOfField(token, "data"), { aad: "user:1" }); }
            catch (error) { ciphertextError = error as TamperedPayloadError; }

            expect(aadError).toBeInstanceOf(TamperedPayloadError);
            expect(ciphertextError).toBeInstanceOf(TamperedPayloadError);
            // Structural identity — same class, same code, same
            // user-visible name, same algorithm.
            expect(aadError!.name).toBe(ciphertextError!.name);
            expect(aadError!.code).toBe(ciphertextError!.code);
            expect(aadError!.algorithm).toBe(ciphertextError!.algorithm);
            // Same user-facing message — no "AAD"/"ciphertext"/"IV"
            // discriminator leaks the failure mode.
            expect(aadError!.message).toBe(ciphertextError!.message);
        });

        test("TamperedPayloadError.message contains no plaintext, ciphertext, IV, MAC, or tag bytes", async () =>
        {
            const plaintext = "the-secret-plaintext-value";
            const token = await manager.encrypt(plaintext);
            const envelope = decodeTokenToEnvelope(token);
            const tampered = flipFirstByteOfField(token, "data");

            let thrown: TamperedPayloadError | null = null;
            try { await manager.decrypt(tampered); }
            catch (error) { thrown = error as TamperedPayloadError; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            const message = thrown!.message;

            // None of the secret-or-ciphertext-shaped values
            // should appear anywhere in the user-facing message.
            expect(message).not.toContain(plaintext);
            expect(message).not.toContain(envelope["data"] as string);
            expect(message).not.toContain(envelope["iv"] as string);
            expect(message).not.toContain(envelope["tag"] as string);
        });
    });

    describe("inner plaintext JSON parse only happens after authentication", () =>
    {
        // `decryptJson` is the canonical place where the framework
        // would create an inner-JSON oracle if it were structured
        // wrong: parse the decrypted bytes as JSON before verifying
        // them. The correct order is verify-then-decrypt-then-parse
        // — and the failure-mode signature proves it: a tampered
        // payload throws `TamperedPayloadError`, NOT a `SyntaxError`
        // from `JSON.parse` on garbage. A SyntaxError would mean
        // JSON.parse ran on unauthenticated bytes — the oracle.

        test("decryptJson on a tampered AEAD payload throws TamperedPayloadError — never a SyntaxError from JSON.parse", async () =>
        {
            const token = await manager.encryptJson({ secret: "value" });
            const tampered = flipFirstByteOfField(token, "data");

            let thrown: unknown = null;
            try { await manager.decryptJson(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            // Specifically NOT a SyntaxError — JSON.parse must
            // never have run on unauthenticated bytes.
            expect(thrown).not.toBeInstanceOf(SyntaxError);
        });

        test("decryptJson on a tampered CBC payload throws TamperedPayloadError — never a SyntaxError", async () =>
        {
            const token = await manager
                .forDriver(EncryptionAlgorithm.Aes256Cbc)
                .encryptJson({ secret: "value" });
            const tampered = flipFirstByteOfField(token, "data");

            let thrown: unknown = null;
            try { await manager.decryptJson(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect(thrown).not.toBeInstanceOf(SyntaxError);
        });
    });

    describe("PayloadSerializer.decode is structural-only — never attempts decryption", () =>
    {
        // The wire-format JSON envelope contains only attacker-
        // visible fields (version, algorithm, kid, base64url-
        // encoded ciphertext bytes, base64url-encoded auth tag
        // bytes, etc.) — nothing in the envelope is plaintext.
        // PayloadSerializer.decode walks the envelope shape and
        // checks per-field validity (presence, type, length,
        // base64url-decodability), but it never calls any cipher
        // primitive. These tests pin that boundary.

        test("decode succeeds on a structurally-valid envelope whose ciphertext bytes are tampered — no decryption is attempted", async () =>
        {
            // The token shape is valid; only the underlying bytes
            // are nonsense. `decode` returns a typed envelope; the
            // failure happens later, in the driver.
            const token = await manager.encrypt("payload");
            const tampered = flipFirstByteOfField(token, "data");

            const envelope = PayloadSerializer.decode(tampered);
            expect(envelope.alg).toBe(EncryptionAlgorithm.Aes256Gcm);
            expect(envelope.data.length).toBeGreaterThan(0);
        });

        test("decode never throws TamperedPayloadError — auth failures are the driver's responsibility, not the serializer's", async () =>
        {
            const token = await manager.encrypt("payload");
            const tampered = flipFirstByteOfField(token, "data");

            // The serializer's contract is structural-only; it
            // returns a typed envelope and signals format problems
            // via InvalidPayloadError / UnsupportedPayloadVersionError.
            // Authentication is a separate concern, handled later.
            let serializerError: unknown = null;
            try { PayloadSerializer.decode(tampered); }
            catch (error) { serializerError = error; }

            expect(serializerError).toBeNull();
        });

        test("decode throws InvalidPayloadError (not TamperedPayloadError) on a structurally-broken envelope", async () =>
        {
            const token = await manager.encrypt("payload");
            const envelope = decodeTokenToEnvelope(token);
            delete envelope["tag"]; // required for AEAD payloads
            const broken = reencodeEnvelopeAsToken(envelope);

            expect(() => PayloadSerializer.decode(broken)).toThrow(InvalidPayloadError);
        });
    });

    describe("manager-level purpose pre-check fires before any cipher work", () =>
    {
        // The manager checks `expectedPurpose === envelope.purpose`
        // and throws TamperedPayloadError BEFORE resolving the
        // key, building AAD, or calling the driver. The signal
        // again is `cause === undefined` — but more strongly, the
        // test would catch a regression where the purpose check
        // was moved AFTER driver dispatch.

        test("calling .decrypt without a purpose binding on a forPurpose payload throws before any cipher path runs", async () =>
        {
            const token = await manager.forPurpose("strict-purpose").encrypt("payload");

            let thrown: unknown = null;
            try { await manager.decrypt(token); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            // Pre-driver throw — no cause attached.
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });
    });
});
