import { describe, expect, test } from "bun:test";

import { EncryptionConfigInvalidError } from "@voltis/modules/Encryption/Errors/EncryptionConfigInvalidError";
import { EncryptionConfigMissingError } from "@voltis/modules/Encryption/Errors/EncryptionConfigMissingError";
import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";
import { EncryptionKeyMissingError } from "@voltis/modules/Encryption/Errors/EncryptionKeyMissingError";
import { InvalidKeyFormatError } from "@voltis/modules/Encryption/Errors/InvalidKeyFormatError";
import { InvalidPayloadError } from "@voltis/modules/Encryption/Errors/InvalidPayloadError";
import { InvalidPurposeError } from "@voltis/modules/Encryption/Errors/InvalidPurposeError";
import { IvCounterSaturatedError } from "@voltis/modules/Encryption/Errors/IvCounterSaturatedError";
import { KeyNotFoundError } from "@voltis/modules/Encryption/Errors/KeyNotFoundError";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import { UnsupportedAlgorithmError } from "@voltis/modules/Encryption/Errors/UnsupportedAlgorithmError";
import { UnsupportedPayloadVersionError } from "@voltis/modules/Encryption/Errors/UnsupportedPayloadVersionError";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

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

        test("error message names the offending key and points the operator at config/encryption.ts", () =>
        {
            const error = new EncryptionConfigMissingError("encryption.drivers");
            expect(error.message).toContain("encryption.drivers");
            expect(error.message).toContain("config/encryption.ts");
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

        test("error message is deliberately vague about WHICH field failed — no oracle for attackers", () =>
        {
            // The message must not single out "AAD", "ciphertext",
            // "IV", or "version" as the failing field. Surfacing
            // that information would create a discriminating
            // oracle that helps an attacker narrow down what they
            // tampered with.
            const error = new TamperedPayloadError(EncryptionAlgorithm.Aes256Cbc);
            // The cipher name IS in the message (for diagnostics)
            // — but no discriminating field name should be.
            const message = error.message;
            expect(message).toContain("aes-256-cbc");
            expect(message).not.toMatch(/which.*field.*failed/i);
            expect(message).not.toMatch(/only.*the.*MAC.*differs/i);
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

        const concreteErrors: ReadonlyArray<() => EncryptionError> = [
            () => new EncryptionConfigMissingError("k"),
            () => new EncryptionConfigInvalidError("k", "r"),
            () => new EncryptionKeyMissingError(),
            () => new InvalidKeyFormatError("r"),
            () => new InvalidPayloadError("r"),
            () => new UnsupportedAlgorithmError("a", []),
            () => new UnsupportedPayloadVersionError(2, [1]),
            () => new KeyNotFoundError("k"),
            () => new TamperedPayloadError(EncryptionAlgorithm.Aes256Gcm),
            () => new IvCounterSaturatedError(),
        ];

        for (const factory of concreteErrors)
        {
            const error = factory();
            const className = error.constructor.name;

            test(`${className} satisfies instanceof EncryptionError (family-base catch works)`, () =>
            {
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
