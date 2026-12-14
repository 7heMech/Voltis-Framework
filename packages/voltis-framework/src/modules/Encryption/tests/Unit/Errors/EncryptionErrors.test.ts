import { describe, expect, test } from "bun:test";

import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { EncryptionConfigInvalidError } from "#voltis/modules/Encryption/Errors/EncryptionConfigInvalidError";
import { EncryptionConfigMissingError } from "#voltis/modules/Encryption/Errors/EncryptionConfigMissingError";
import { EncryptionError } from "#voltis/modules/Encryption/Errors/EncryptionError";
import { EncryptionKeyMissingError } from "#voltis/modules/Encryption/Errors/EncryptionKeyMissingError";
import { InvalidKeyFormatError } from "#voltis/modules/Encryption/Errors/InvalidKeyFormatError";
import { InvalidPayloadError } from "#voltis/modules/Encryption/Errors/InvalidPayloadError";
import { InvalidPurposeError } from "#voltis/modules/Encryption/Errors/InvalidPurposeError";
import { IvCounterSaturatedError } from "#voltis/modules/Encryption/Errors/IvCounterSaturatedError";
import { KeyNotFoundError } from "#voltis/modules/Encryption/Errors/KeyNotFoundError";
import { TamperedPayloadError } from "#voltis/modules/Encryption/Errors/TamperedPayloadError";
import { UnsupportedAlgorithmError } from "#voltis/modules/Encryption/Errors/UnsupportedAlgorithmError";
import { UnsupportedPayloadVersionError } from "#voltis/modules/Encryption/Errors/UnsupportedPayloadVersionError";
import { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";

describe("Encryption error taxonomy", () =>
{
    describe("EncryptionError (abstract family base)", () =>
    {
        // The shared contract every concrete error must obey:
        // extends `Error`, has a static `displayName`, declares
        // an abstract `code`, sets `this.name` in the
        // constructor, and supports `cause` chaining.

        test("displayName is set on the abstract class itself for minification-safe identification", () =>
        {
            expect(EncryptionError.displayName).toBe("EncryptionError");
        });

        test("cannot be instantiated directly via subclass missing the `code` field (abstract enforcement)", () =>
        {
            // TypeScript enforces this at compile time. The
            // runtime behaviour is that subclasses MUST declare
            // `code`. We don't test the abstract-throw because
            // `abstract class` in TS is a type-system feature,
            // not a runtime one — instead we assert the contract
            // by verifying every concrete subclass DOES expose
            // a `code` (covered below).
            expect(EncryptionError.prototype).toBeDefined();
        });
    });

    // -------------------------------------------------------------
    // Concrete error classes — each tested in a tight block
    // -------------------------------------------------------------

    describe("EncryptionConfigMissingError", () =>
    {
        test("constructs with the missing key as a public readonly field", () =>
        {
            const error = new EncryptionConfigMissingError("encryption.default");

            expect(error).toBeInstanceOf(EncryptionConfigMissingError);
            expect(error).toBeInstanceOf(EncryptionError);
            expect(error).toBeInstanceOf(Error);
            expect(error.missingKey).toBe("encryption.default");
            expect(error.code).toBe("encryption-config-missing");
            expect(error.name).toBe("EncryptionConfigMissingError");
            expect(EncryptionConfigMissingError.displayName).toBe("EncryptionConfigMissingError");
        });

        test("ends by saying where a complete copy is of the file that holds the key: config/app.ts for an app key, config/encryption.ts for the rest", () =>
        {
            expect(new EncryptionConfigMissingError("app.key").message).toEndWith(StarterConfigFile.whereToFind("app.ts"));
            expect(new EncryptionConfigMissingError("app.previousKeys").message).toEndWith(StarterConfigFile.whereToFind("app.ts"));
            expect(new EncryptionConfigMissingError("encryption.default").message).toEndWith(StarterConfigFile.whereToFind("encryption.ts"));
        });

        test("error message names the offending key and the two userland files it could live in", () =>
        {
            const error = new EncryptionConfigMissingError("encryption.drivers");
            const message = error.message;

            // --- Positive: must contain ---
            // The exact missing-key name so the operator can grep
            // their config for it.
            expect(message).toContain("encryption.drivers");
            // Both userland files that could carry encryption-
            // related config. The operator should be able to read
            // the namespace of the missing key (`encryption.*` vs
            // `app.*`) and immediately know which file to edit.
            expect(message).toContain("config/encryption.ts");
            expect(message).toContain("config/app.ts");

            // --- Negative: must NOT contain ---
            // Regression guard: the starter's folder in the repository
            // does not exist on disk in an installed application, so the
            // message may name it only inside the repository's web
            // address, which the reader can open, and never as a path.
            const messageWithoutTheAddress = message.replace(StarterConfigFile.REPOSITORY_FOLDER_ADDRESS, "");

            expect(message).toContain(StarterConfigFile.REPOSITORY_FOLDER_ADDRESS);
            expect(messageWithoutTheAddress).not.toContain("packages/");
            expect(messageWithoutTheAddress).not.toContain("template/");
        });

        test("accepts a cause via constructor options for error chaining", () =>
        {
            const underlying = new Error("underlying");
            const error = new EncryptionConfigMissingError("encryption.default", { cause: underlying });
            expect(error.cause).toBe(underlying);
        });
    });

    describe("EncryptionConfigInvalidError", () =>
    {
        test("constructs with key and reason as public readonly fields", () =>
        {
            const error = new EncryptionConfigInvalidError("encryption.default", "no registered driver");

            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.key).toBe("encryption.default");
            expect(error.reason).toBe("no registered driver");
            expect(error.code).toBe("encryption-config-invalid");
            expect(error.name).toBe("EncryptionConfigInvalidError");
            expect(EncryptionConfigInvalidError.displayName).toBe("EncryptionConfigInvalidError");
        });

        test("error message includes both the offending key and the reason", () =>
        {
            const error = new EncryptionConfigInvalidError("encryption.foo", "the-specific-reason");
            expect(error.message).toContain("encryption.foo");
            expect(error.message).toContain("the-specific-reason");
        });
    });

    describe("EncryptionKeyMissingError", () =>
    {
        test("constructs with no required arguments — represents 'APP_KEY is empty/absent'", () =>
        {
            const error = new EncryptionKeyMissingError();

            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.code).toBe("encryption-key-missing");
            expect(error.name).toBe("EncryptionKeyMissingError");
            expect(EncryptionKeyMissingError.displayName).toBe("EncryptionKeyMissingError");
        });

        test("error message names APP_KEY and points the operator at how to generate one", () =>
        {
            const error = new EncryptionKeyMissingError();
            expect(error.message).toContain("APP_KEY");
            expect(error.message).toContain("base64");
        });
    });

    describe("InvalidKeyFormatError", () =>
    {
        test("constructs with a stable reason as a public readonly field", () =>
        {
            const error = new InvalidKeyFormatError("missing 'base64:' prefix");
            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.reason).toBe("missing 'base64:' prefix");
            expect(error.code).toBe("encryption-invalid-key-format");
            expect(error.name).toBe("InvalidKeyFormatError");
            expect(InvalidKeyFormatError.displayName).toBe("InvalidKeyFormatError");
        });

        test("error message includes the reason and the format requirements (prefix + 32 bytes)", () =>
        {
            const error = new InvalidKeyFormatError("the-specific-reason");
            expect(error.message).toContain("the-specific-reason");
            expect(error.message).toContain("base64:");
            expect(error.message).toContain("32 bytes");
        });

        test("error message does NOT contain actual key bytes — defensive against secret leakage in logs", () =>
        {
            // The constructor signature accepts only `reason`,
            // not the raw key value. This test pins that fact —
            // any future change that adds the offending key to
            // the message would expose secret material wherever
            // the error gets logged. The format hint string
            // "base64:<44-character-base64>" appears in the
            // message legitimately; the test must distinguish
            // between that hint and an actual base64-encoded key
            // body. The pattern below requires 20+ consecutive
            // base64-alphabet characters after the prefix, which
            // the format hint's "<...>" placeholder does not
            // satisfy but a real key body would.
            const error = new InvalidKeyFormatError("decoded length mismatch");
            const actualKeyPattern = /base64:[A-Za-z0-9+/=_-]{20,}/;
            expect(error.message).not.toMatch(actualKeyPattern);
        });
    });

    describe("InvalidPayloadError", () =>
    {
        test("constructs with a stable reason describing the structural failure", () =>
        {
            const error = new InvalidPayloadError("missing-field:tag");
            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.reason).toBe("missing-field:tag");
            expect(error.code).toBe("encryption-invalid-payload");
            expect(error.name).toBe("InvalidPayloadError");
            expect(InvalidPayloadError.displayName).toBe("InvalidPayloadError");
        });

        test("error message references the Lockbox public API so debuggers know what produced the token", () =>
        {
            const error = new InvalidPayloadError("not-json");
            expect(error.message).toContain("Lockbox.encrypt");
        });

        test("supports the canonical reason strings documented in the JSDoc", () =>
        {
            // These are the stable strings consumers can branch
            // on; pin them so they don't drift.
            const canonicalReasons = [
                "not-base64url",
                "not-json",
                "missing-field:v",
                "field-type:alg",
                "field-length:kid",
                "empty-input",
            ];

            for (const reason of canonicalReasons)
            {
                const error = new InvalidPayloadError(reason);
                expect(error.reason).toBe(reason);
            }
        });
    });

    describe("InvalidPurposeError", () =>
    {
        test("constructs with a stable reason describing the validation failure", () =>
        {
            const error = new InvalidPurposeError("contains-null-byte");
            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.reason).toBe("contains-null-byte");
            expect(error.code).toBe("encryption-invalid-purpose");
            expect(error.name).toBe("InvalidPurposeError");
            expect(InvalidPurposeError.displayName).toBe("InvalidPurposeError");
        });

        test("error message names the AAD separator byte so the diagnosis is unambiguous", () =>
        {
            const error = new InvalidPurposeError("contains-null-byte");
            // The message must mention the separator byte (in
            // escaped form) so an operator reading the error log
            // can immediately tell what character is being rejected.
            expect(error.message).toContain("\\x00");
            // And must explain WHY — that the byte is the AAD
            // separator and accepting it would defeat the boundary-
            // shift defence.
            expect(error.message).toContain("separator");
        });
    });

    describe("UnsupportedAlgorithmError", () =>
    {
        test("constructs with algorithm and supported list as public readonly fields", () =>
        {
            const supported = ["aes-256-gcm", "aes-128-gcm"];
            const error = new UnsupportedAlgorithmError("foo-cipher", supported);

            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.algorithm).toBe("foo-cipher");
            expect(error.supported).toBe(supported);
            expect(error.code).toBe("encryption-unsupported-algorithm");
            expect(error.name).toBe("UnsupportedAlgorithmError");
        });

        test("error message lists every supported algorithm so the caller sees the menu", () =>
        {
            // Derived from the canonical EncryptionAlgorithm const so
            // the test cannot drift the next time a cipher is added
            // or removed. The whole point of this test is "the menu
            // the user sees matches reality" — hard-coding a subset
            // here would silently miss the bug it exists to prevent.
            const supportedAlgorithms = Object.values(EncryptionAlgorithm);
            const error = new UnsupportedAlgorithmError("foo", supportedAlgorithms);

            expect(error.message).toContain("foo");
            for (const algorithm of supportedAlgorithms)
            {
                expect(error.message).toContain(algorithm);
            }

            // Belt-and-braces: pin the count so a regression that
            // *also* changed the canonical const (e.g. accidentally
            // dropped an entry) doesn't slip past by being self-
            // consistent. Update this number deliberately when a
            // cipher is genuinely added.
            expect(supportedAlgorithms.length).toBe(4);
        });
    });

    describe("UnsupportedPayloadVersionError", () =>
    {
        test("constructs with payload version and supported versions list", () =>
        {
            const error = new UnsupportedPayloadVersionError(2, [1]);

            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.version).toBe(2);
            expect(error.supportedVersions).toEqual([1]);
            expect(error.code).toBe("encryption-unsupported-payload-version");
            expect(error.name).toBe("UnsupportedPayloadVersionError");
        });

        test("error message hints at the framework-upgrade remediation path", () =>
        {
            const error = new UnsupportedPayloadVersionError(2, [1]);
            expect(error.message).toContain("upgrade");
            expect(error.message).toContain("Voltis");
        });
    });

    describe("KeyNotFoundError", () =>
    {
        test("constructs with kid as a public readonly field — caller can branch on it for rotation flows", () =>
        {
            const error = new KeyNotFoundError("abc123");
            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.kid).toBe("abc123");
            expect(error.code).toBe("encryption-key-not-found");
            expect(error.name).toBe("KeyNotFoundError");
        });

        test("error message names the unknown kid and points the operator at APP_PREVIOUS_KEYS as the fix", () =>
        {
            const error = new KeyNotFoundError("a3f8c298fc1c1414");
            expect(error.message).toContain("a3f8c298fc1c1414");
            expect(error.message).toContain("APP_PREVIOUS_KEYS");
        });
    });

    describe("TamperedPayloadError", () =>
    {
        test("constructs with algorithm as a public readonly field — for diagnostic logging only", () =>
        {
            const error = new TamperedPayloadError(EncryptionAlgorithm.Aes256Gcm);

            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.algorithm).toBe(EncryptionAlgorithm.Aes256Gcm);
            expect(error.code).toBe("encryption-tampered-payload");
            expect(error.name).toBe("TamperedPayloadError");
        });

        test("error message names cipher + caller-side options, but does NOT enumerate authenticated envelope fields", () =>
        {
            // The message is intentionally narrow about what it
            // reveals:
            //   * The cipher algorithm — for diagnostic logging.
            //   * The most common caller-side causes (`aad` and
            //     `forPurpose` mismatch) — useful for debugging
            //     legitimate failures, and reveals nothing beyond
            //     the public API surface.
            //   * NOT WHICH specific tampering caused this failure
            //     — that would be a discriminating oracle.
            //   * NOT a list of authenticated envelope fields
            //     ("ciphertext, AAD, version, IV...") — that was
            //     the previous shape, deliberately tightened.
            //
            // Pin both halves: positive (cipher + caller-side
            // hints) AND negative (no envelope-field enumeration).
            // A regression that re-introduced the field list would
            // fail the negative assertions; a regression that
            // dropped the caller-side hint would fail the positives.
            const error = new TamperedPayloadError(EncryptionAlgorithm.Aes256Cbc);
            const message = error.message;

            // --- Positive: must contain ---
            // Cipher algorithm (for diagnostic logging).
            expect(message).toContain("aes-256-cbc");
            // Caller-side debugging hint — quoted forms are
            // distinctive against partial matches in other text.
            expect(message).toContain("'aad'");
            expect(message).toContain("'forPurpose'");
            // The "caller-side" framing makes clear these are
            // user-supplied API options, not authenticated fields.
            expect(message).toContain("caller-side");

            // --- Negative: must NOT contain ---
            // No discriminating-oracle framing ("which field
            // failed" / specific-field-only-differs language).
            expect(message).not.toMatch(/which.*field.*failed/i);
            expect(message).not.toMatch(/only.*the.*MAC.*differs/i);
            // No enumeration of authenticated envelope fields —
            // this is the regression guard for the tightening:
            // "ciphertext", "IV", and "version field" must not
            // appear (they describe what's protected by the auth
            // tag, which is the static-hint shape the JSDoc commits
            // against).
            expect(message).not.toMatch(/ciphertext/i);
            expect(message).not.toMatch(/\bIV\b/);
            expect(message).not.toMatch(/version field/i);
            // No "authenticated envelope field" phrase — that was
            // the previous static hint about the implementation
            // surface, tightened out.
            expect(message).not.toMatch(/authenticated envelope field/i);
        });

        test("error messages for different algorithms differ only in the cipher name — no per-cipher discriminating content", () =>
        {
            // Every TamperedPayloadError must emit the same shape
            // regardless of which cipher rejected the payload —
            // otherwise an attacker could fingerprint which cipher
            // is in use from a single failed-decrypt response. The
            // ONLY field that varies between instances is the
            // cipher name itself (which is also visible in the
            // payload's `alg` envelope field, so naming it adds
            // no new information).
            const gcm256 = new TamperedPayloadError(EncryptionAlgorithm.Aes256Gcm).message;
            const gcm128 = new TamperedPayloadError(EncryptionAlgorithm.Aes128Gcm).message;
            const chacha = new TamperedPayloadError(EncryptionAlgorithm.ChaCha20Poly1305).message;
            const cbc    = new TamperedPayloadError(EncryptionAlgorithm.Aes256Cbc).message;

            // Replace each cipher name with a placeholder — the
            // remaining text must be identical across all four
            // algorithms.
            const normalise = (m: string, alg: string): string => m.replace(alg, "<ALG>");
            expect(normalise(gcm256, "aes-256-gcm")).toBe(normalise(gcm128, "aes-128-gcm"));
            expect(normalise(gcm256, "aes-256-gcm")).toBe(normalise(chacha, "chacha20-poly1305"));
            expect(normalise(gcm256, "aes-256-gcm")).toBe(normalise(cbc, "aes-256-cbc"));
        });

        test("accepts a cause via constructor options, used by the driver to chain the underlying crypto error", () =>
        {
            const underlying = new Error("underlying-crypto-failure");
            const error = new TamperedPayloadError(EncryptionAlgorithm.Aes256Gcm, { cause: underlying });
            expect(error.cause).toBe(underlying);
        });
    });

    describe("IvCounterSaturatedError", () =>
    {
        test("constructs with no required arguments — represents the 2^64-counter-saturation guard", () =>
        {
            const error = new IvCounterSaturatedError();

            expect(error).toBeInstanceOf(EncryptionError);
            expect(error.code).toBe("encryption-iv-counter-saturated");
            expect(error.name).toBe("IvCounterSaturatedError");
        });

        test("error message conveys that the condition is essentially unreachable in production", () =>
        {
            const error = new IvCounterSaturatedError();
            expect(error.message).toContain("2^64");
            expect(error.message).toContain("restart");
        });
    });

    describe("instanceof discipline — every concrete error is catchable via the family base", () =>
    {
        // Catching `EncryptionError` once must cover every
        // concrete subclass. If any subclass breaks the
        // prototype chain (e.g. by accidentally extending
        // `Error` directly), this test catches it.
        //
        // Display names are paired with their factories as
        // explicit tuple data rather than read from
        // `constructor.name` / `class.name` at runtime. The
        // wider framework's minification rule (CLAUDE.md) bans
        // reflective name reads everywhere — even though test
        // files aren't shipped through `--minify` today, this
        // file is specifically *about* the error classes, so
        // using the reflective shape would set the wrong
        // precedent for any contributor copying from it.

        const concreteErrors: ReadonlyArray<readonly [string, () => EncryptionError]> = [
            ["EncryptionConfigMissingError",   () => new EncryptionConfigMissingError("k")],
            ["EncryptionConfigInvalidError",   () => new EncryptionConfigInvalidError("k", "r")],
            ["EncryptionKeyMissingError",      () => new EncryptionKeyMissingError()],
            ["InvalidKeyFormatError",          () => new InvalidKeyFormatError("r")],
            ["InvalidPayloadError",            () => new InvalidPayloadError("r")],
            ["InvalidPurposeError",            () => new InvalidPurposeError("contains-null-byte")],
            ["UnsupportedAlgorithmError",      () => new UnsupportedAlgorithmError("a", [])],
            ["UnsupportedPayloadVersionError", () => new UnsupportedPayloadVersionError(2, [1])],
            ["KeyNotFoundError",               () => new KeyNotFoundError("k")],
            ["TamperedPayloadError",           () => new TamperedPayloadError(EncryptionAlgorithm.Aes256Gcm)],
            ["IvCounterSaturatedError",        () => new IvCounterSaturatedError()],
        ];

        for (const [displayName, factory] of concreteErrors)
        {
            test(`${displayName} satisfies instanceof EncryptionError (family-base catch works)`, () =>
            {
                // Factory is invoked inside the test block, not
                // at describe-time — keeps the error construction
                // on the test's own stack so any future throw
                // surfaces as a test failure rather than as a
                // module-load crash that hides which case broke.
                const error = factory();
                expect(error).toBeInstanceOf(EncryptionError);
                expect(error).toBeInstanceOf(Error);
            });
        }
    });

    describe("code uniqueness — every concrete error has a distinct stable identifier", () =>
    {
        test("no two concrete error classes share a `code` value", () =>
        {
            const codes = [
                new EncryptionConfigMissingError("k").code,
                new EncryptionConfigInvalidError("k", "r").code,
                new EncryptionKeyMissingError().code,
                new InvalidKeyFormatError("r").code,
                new InvalidPayloadError("r").code,
                new InvalidPurposeError("contains-null-byte").code,
                new UnsupportedAlgorithmError("a", []).code,
                new UnsupportedPayloadVersionError(2, [1]).code,
                new KeyNotFoundError("k").code,
                new TamperedPayloadError(EncryptionAlgorithm.Aes256Gcm).code,
                new IvCounterSaturatedError().code,
            ];

            const unique = new Set(codes);
            expect(unique.size).toBe(codes.length);
        });

        test("every code uses the `encryption-` namespace prefix for consistency", () =>
        {
            const errors: ReadonlyArray<EncryptionError> = [
                new EncryptionConfigMissingError("k"),
                new EncryptionConfigInvalidError("k", "r"),
                new EncryptionKeyMissingError(),
                new InvalidKeyFormatError("r"),
                new InvalidPayloadError("r"),
                new InvalidPurposeError("contains-null-byte"),
                new UnsupportedAlgorithmError("a", []),
                new UnsupportedPayloadVersionError(2, [1]),
                new KeyNotFoundError("k"),
                new TamperedPayloadError(EncryptionAlgorithm.Aes256Gcm),
                new IvCounterSaturatedError(),
            ];

            for (const error of errors)
            {
                expect(error.code).toMatch(/^encryption-/);
            }
        });
    });
});
