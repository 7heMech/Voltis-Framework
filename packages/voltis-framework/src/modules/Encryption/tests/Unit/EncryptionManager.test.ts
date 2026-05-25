import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { BoundLockbox } from "@voltis/modules/Encryption/BoundLockbox";
import { EncryptionDriver, type DecryptInput, type EncryptInput, type EncryptOutput } from "@voltis/modules/Encryption/Drivers/EncryptionDriver";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import { InvalidPayloadError } from "@voltis/modules/Encryption/Errors/InvalidPayloadError";
import { KeyNotFoundError } from "@voltis/modules/Encryption/Errors/KeyNotFoundError";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import { UnsupportedAlgorithmError } from "@voltis/modules/Encryption/Errors/UnsupportedAlgorithmError";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { KeyManager } from "@voltis/modules/Encryption/KeyManager";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { CbcHmacAlgorithm } from "@voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";
import { TEST_APP_KEY } from "@voltis/modules/Testing/Internal/Encryption/EncryptionFixtureDefaults";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

describe("EncryptionManager (engine — top-level API and internal orchestration)", () =>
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

    describe("driver(name?) — raw EncryptionDriver access", () =>
    {
        test("returns an EncryptionDriver subclass for every registered algorithm", () =>
        {
            const drivers = [
                EncryptionAlgorithm.Aes256Gcm,
                EncryptionAlgorithm.Aes128Gcm,
                EncryptionAlgorithm.ChaCha20Poly1305,
                EncryptionAlgorithm.Aes256Cbc,
            ] as const;

            for (const algorithm of drivers)
            {
                const driver = manager.driver(algorithm);
                expect(driver).toBeInstanceOf(EncryptionDriver);
                expect(driver.algorithm).toBe(algorithm);
            }
        });

        test("driver() with no argument returns the configured default driver", () =>
        {
            // makeEncryptionManager() configures aes-256-gcm as
            // the default; pinning the no-arg path here.
            const defaultDriver = manager.driver();
            expect(defaultDriver.algorithm).toBe(EncryptionAlgorithm.Aes256Gcm);
        });

        test("driver(unknown) throws UnsupportedAlgorithmError listing the available algorithms", () =>
        {
            let thrown: unknown = null;
            try { manager.driver("not-a-real-cipher" as EncryptionAlgorithm); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(UnsupportedAlgorithmError);
            expect((thrown as UnsupportedAlgorithmError).algorithm).toBe("not-a-real-cipher");
            expect((thrown as UnsupportedAlgorithmError).supported.length).toBeGreaterThan(0);
        });
    });

    describe("forPurpose / forDriver — chainable BoundLockbox factories", () =>
    {
        test("forPurpose returns a BoundLockbox carrying the purpose binding", () =>
        {
            const bound = manager.forPurpose("email");
            expect(bound).toBeInstanceOf(BoundLockbox);
        });

        test("forDriver returns a BoundLockbox carrying the algorithm binding", () =>
        {
            const bound = manager.forDriver(EncryptionAlgorithm.Aes128Gcm);
            expect(bound).toBeInstanceOf(BoundLockbox);
        });
    });

    describe("top-level encrypt / decrypt — default driver, default purpose", () =>
    {
        test("encrypt → decrypt round-trips a plaintext string", async () =>
        {
            const token = await manager.encrypt("the-plaintext");
            const back = await manager.decrypt(token);
            expect(back).toBe("the-plaintext");
        });

        test("encrypt accepts a Buffer input and decrypt yields the UTF-8 string representation", async () =>
        {
            const buffer = Buffer.from("buffer-plaintext", "utf8");
            const token = await manager.encrypt(buffer);
            const back = await manager.decrypt(token);
            expect(back).toBe("buffer-plaintext");
        });

        test("encryptJson + decryptJson round-trips a typed object", async () =>
        {
            const obj = { userId: 42, role: "admin", flag: true };
            const token = await manager.encryptJson(obj);
            const back = await manager.decryptJson<typeof obj>(token);
            expect(back).toEqual(obj);
        });

        test("encryptBuffer + decryptBuffer round-trips binary bytes (no base64url wrap)", async () =>
        {
            const binary = Buffer.from([0x00, 0xff, 0x42, 0x10, 0x80]);
            const envelope = await manager.encryptBuffer(binary);
            // The bytes form is shorter than the string form
            // would be (no outer base64url overhead).
            expect(envelope.toString("utf8")).toContain("\"v\":1");
            const back = await manager.decryptBuffer(envelope);
            expect(back.equals(binary)).toBe(true);
        });

        test("encrypt with AAD requires the same AAD on decrypt — mismatched AAD throws TamperedPayloadError", async () =>
        {
            const token = await manager.encrypt("secret", { aad: "user:1" });
            await expect(manager.decrypt(token, { aad: "user:2" })).rejects.toBeInstanceOf(TamperedPayloadError);
        });
    });

    describe("tryDecrypt — Result-returning variant for normal-flow failures", () =>
    {
        test("returns Result.ok on a happy-path decrypt", async () =>
        {
            const token = await manager.encrypt("payload");
            const result = await manager.tryDecrypt(token);

            expect(result.ok).toBe(true);
            if (result.ok === true)
            {
                expect(result.value).toBe("payload");
            }
        });

        test("returns Result.error wrapping the EncryptionError on an authentication failure", async () =>
        {
            const token = await manager.encrypt("payload", { aad: "user:1" });
            const result = await manager.tryDecrypt(token, { aad: "user:2" });

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(EncryptionError);
                expect(result.error).toBeInstanceOf(TamperedPayloadError);
            }
        });

        test("returns Result.error on a structurally-invalid payload (InvalidPayloadError captured, not thrown)", async () =>
        {
            const result = await manager.tryDecrypt("not-a-valid-token!@#$%");

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(InvalidPayloadError);
            }
        });

        test("non-EncryptionError throws propagate unwrapped — the Result catch is family-scoped, not catch-all", async () =>
        {
            // The contract being pinned: tryDecrypt's `catch` only
            // wraps `EncryptionError` subclasses into `Result.error`.
            // Anything else — a driver bug, a native crypto failure,
            // a programmer error inside a userland custom driver —
            // must propagate unchanged, so the caller's normal error
            // handling (framework exception dispatch, alerting, etc.)
            // can see it instead of having it silently absorbed into
            // an `error.ok === false` branch the caller may treat as
            // routine.
            //
            // To exercise the propagation branch we wire a stub
            // driver whose `decrypt` throws a plain `Error` (not an
            // `EncryptionError`). Encrypting through the stub produces
            // a real envelope; decrypting routes back to the stub by
            // the envelope's `alg`, the stub throws, and we assert
            // tryDecrypt re-throws the SAME instance — not a wrapped
            // copy, not an `EncryptionError` subclass.
            const simulatedNativeError = new Error("simulated non-EncryptionError failure inside driver");

            class ThrowingStubDriver extends EncryptionDriver
            {
                public override readonly algorithm = EncryptionAlgorithm.Aes256Gcm;
                public override readonly keyLength = 32;
                public override readonly ivLength  = 12;

                public override async encrypt(_input: EncryptInput): Promise<EncryptOutput>
                {
                    // Field shapes mirror what a real AEAD driver
                    // returns so the envelope composer / serializer
                    // accept the output and produce a parseable token.
                    return {
                        iv:         Buffer.alloc(12, 0),
                        ciphertext: Buffer.from("stub-ciphertext", "utf8"),
                        tag:        Buffer.alloc(16, 0),
                    };
                }

                public override async decrypt(_input: DecryptInput): Promise<Buffer>
                {
                    throw simulatedNativeError;
                }
            }

            const stubManager = new EncryptionManager(
                {
                    default: EncryptionAlgorithm.Aes256Gcm,
                    drivers: { "aes-256-cbc": { hmac: CbcHmacAlgorithm.Sha256 } },
                },
                { [EncryptionAlgorithm.Aes256Gcm]: new ThrowingStubDriver() },
                new KeyManager(KeyManager.parseAppKey(TEST_APP_KEY), [])
            );

            const token = await stubManager.encrypt("anything");

            let captured: unknown = null;
            try
            {
                await stubManager.tryDecrypt(token);
            }
            catch (error)
            {
                captured = error;
            }

            // Identity check — the family-scoped catch must let the
            // exact instance through, not re-throw a wrapped copy.
            expect(captured).toBe(simulatedNativeError);
            // Belt-and-braces: confirm it didn't get promoted into the
            // EncryptionError hierarchy on the way out.
            expect(captured).not.toBeInstanceOf(EncryptionError);
        });
    });

    describe("usesCurrentKey — rotation diagnostic", () =>
    {
        test("returns true for a freshly-encrypted token (it was just made with the current key)", async () =>
        {
            const token = await manager.encrypt("fresh");
            expect(manager.usesCurrentKey(token)).toBe(true);
        });

        test("returns false for an unparseable token (defensive — re-encryption is safer than skipping)", () =>
        {
            expect(manager.usesCurrentKey("not-a-parseable-token!@#$%")).toBe(false);
        });
    });

    describe("inspect — payload metadata without decryption", () =>
    {
        test("returns Result.ok with kid, algorithm, wasRotated=false, purpose=null, and payloadVersion=1 for a default-purpose token", async () =>
        {
            const token = await manager.encrypt("payload");
            const result = manager.inspect(token);

            expect(result.ok).toBe(true);
            if (result.ok === true)
            {
                expect(result.value.usedKid.length).toBe(16);
                expect(result.value.usedAlgorithm).toBe(EncryptionAlgorithm.Aes256Gcm);
                expect(result.value.wasRotated).toBe(false);
                expect(result.value.purpose).toBeNull();
                expect(result.value.payloadVersion).toBe(1);
            }
        });

        test("reports the purpose of a forPurpose-encrypted token", async () =>
        {
            const token = await manager.forPurpose("email-verification").encrypt("payload");
            const result = manager.inspect(token);

            if (result.ok === true)
            {
                expect(result.value.purpose).toBe("email-verification");
            }
            else { throw new Error("expected ok result"); }
        });

        test("reports the algorithm of a non-default-cipher token", async () =>
        {
            const token = await manager.forDriver(EncryptionAlgorithm.Aes256Cbc).encrypt("payload");
            const result = manager.inspect(token);

            if (result.ok === true)
            {
                expect(result.value.usedAlgorithm).toBe(EncryptionAlgorithm.Aes256Cbc);
            }
            else { throw new Error("expected ok result"); }
        });

        test("returns Result.error on a malformed token", () =>
        {
            const result = manager.inspect("not-a-token");

            expect(result.ok).toBe(false);
            if (result.ok === false)
            {
                expect(result.error).toBeInstanceOf(EncryptionError);
            }
        });
    });

    describe("error propagation — payload with kid referencing an unknown key", () =>
    {
        test("decrypt throws KeyNotFoundError carrying the unknown kid", async () =>
        {
            // Tamper a real token's kid to a value the manager
            // does not have. The payload structure is still
            // valid; only the kid is wrong.
            const token = await manager.encrypt("payload");
            const envelope = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Record<string, unknown>;
            envelope["kid"] = "fffeeeddccbbaa99";  // 16 hex chars (passes structural validation) but no key matches
            const tampered = Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");

            let thrown: unknown = null;
            try { await manager.decrypt(tampered); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(KeyNotFoundError);
            expect((thrown as KeyNotFoundError).kid).toBe("fffeeeddccbbaa99");
        });
    });
});
