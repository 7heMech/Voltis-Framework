import { describe, expect, test } from "bun:test";

import { CalibrationFailedError } from "@voltis/modules/Hashing/Errors/CalibrationFailedError";
import { HashingConfigMissingError } from "@voltis/modules/Hashing/Errors/HashingConfigMissingError";
import { HashingError } from "@voltis/modules/Hashing/Errors/HashingError";
import { InvalidEncodingError } from "@voltis/modules/Hashing/Errors/InvalidEncodingError";
import { InvalidHashFormatError } from "@voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { UnsupportedAlgorithmError } from "@voltis/modules/Hashing/Errors/UnsupportedAlgorithmError";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { createWrittenTestLogRecord } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("Hashing module errors", () => {
    describe("the family base — HashingError", () => {
        test("every concrete error is `instanceof HashingError`, enabling a single catch-all handler mapping", () => {
            // Userland binds `{ exceptions: [HashingError], handler: ... }`
            // on HttpKernel to catch the whole module's failures. The
            // prototype-chain dispatch the framework uses depends on
            // every subclass actually extending the family base.
            expect(new UnsupportedAlgorithmError("foo", ["argon2id"])).toBeInstanceOf(HashingError);
            expect(new InvalidHashFormatError("garbage", "no idea")).toBeInstanceOf(HashingError);
            expect(new HashingConfigMissingError("hashing.default")).toBeInstanceOf(HashingError);
            expect(new CalibrationFailedError(200, 64)).toBeInstanceOf(HashingError);
            expect(new InvalidEncodingError("rot13")).toBeInstanceOf(HashingError);
        });

        test("every concrete error is also `instanceof Error` (real JS Error subtype, not a value-object impostor)", () => {
            expect(new UnsupportedAlgorithmError("foo", ["argon2id"])).toBeInstanceOf(Error);
            expect(new InvalidHashFormatError("garbage", "no idea")).toBeInstanceOf(Error);
            expect(new HashingConfigMissingError("hashing.default")).toBeInstanceOf(Error);
            expect(new CalibrationFailedError(200, 64)).toBeInstanceOf(Error);
            expect(new InvalidEncodingError("rot13")).toBeInstanceOf(Error);
        });
    });

    describe("displayName + name minification-safety contract", () => {
        // Every error class in the family carries a `displayName`
        // static and sets `this.name` in the constructor — the
        // framework's exception reporter reads `name` to label log
        // records and `displayName` survives identifier-mangling
        // production bundles. Both must match the class name exactly.
        test("UnsupportedAlgorithmError carries the contract pair", () => {
            const error = new UnsupportedAlgorithmError("foo", []);
            expect(UnsupportedAlgorithmError.displayName).toBe("UnsupportedAlgorithmError");
            expect(error.name).toBe("UnsupportedAlgorithmError");
        });
        test("InvalidHashFormatError carries the contract pair", () => {
            const error = new InvalidHashFormatError("x", "y");
            expect(InvalidHashFormatError.displayName).toBe("InvalidHashFormatError");
            expect(error.name).toBe("InvalidHashFormatError");
        });
        test("a logged InvalidHashFormatError writes no more of the stored hash than its message's start", () => {
            // The input is a stored password hash; its field holds all of
            // it, and a log must not.
            const storedHash = `$argon2id$v=19$m=65536,t=3,p=4$${"s".repeat(22)}$${"h".repeat(43)}-tail-only-in-the-field`;
            const error = new InvalidHashFormatError(storedHash, "unknown parameter");

            const line = new JsonFormatter().format(createWrittenTestLogRecord({ context: { error: error } }));

            expect(error.input).toBe(storedHash);
            expect(line).not.toContain("-tail-only-in-the-field");
            expect(JSON.parse(line).context.error.properties).toEqual({ code: "hashing-invalid-hash-format" });
        });
        test("HashingConfigMissingError carries the contract pair", () => {
            const error = new HashingConfigMissingError("hashing.default");
            expect(HashingConfigMissingError.displayName).toBe("HashingConfigMissingError");
            expect(error.name).toBe("HashingConfigMissingError");
        });
        test("CalibrationFailedError carries the contract pair", () => {
            const error = new CalibrationFailedError(200, 64);
            expect(CalibrationFailedError.displayName).toBe("CalibrationFailedError");
            expect(error.name).toBe("CalibrationFailedError");
        });
        test("InvalidEncodingError carries the contract pair", () => {
            const error = new InvalidEncodingError("rot13");
            expect(InvalidEncodingError.displayName).toBe("InvalidEncodingError");
            expect(error.name).toBe("InvalidEncodingError");
        });
    });

    describe("machine-readable codes are stable identifiers", () => {
        // `.code` is the abstract field every HashingError subclass
        // must declare. Tests pin the exact value because logs and
        // alert rules will match on these strings.
        test("each error advertises its kebab-case identifier", () => {
            expect(new UnsupportedAlgorithmError("foo", []).code).toBe("hashing-unsupported-algorithm");
            expect(new InvalidHashFormatError("x", "y").code).toBe("hashing-invalid-hash-format");
            expect(new HashingConfigMissingError("hashing.default").code).toBe("hashing-config-missing");
            expect(new CalibrationFailedError(200, 64).code).toBe("hashing-calibration-failed");
            expect(new InvalidEncodingError("rot13").code).toBe("hashing-invalid-encoding");
        });
    });

    describe("typed properties surface the failure context", () => {
        test("UnsupportedAlgorithmError carries the requested name + the supported list", () => {
            const supported = ["argon2id", "bcrypt"];
            const error = new UnsupportedAlgorithmError("foo", supported);
            expect(error.algorithm).toBe("foo");
            expect(error.supported).toEqual(supported);
            expect(error.message).toContain("foo");
            expect(error.message).toContain("argon2id");
            expect(error.message).toContain("bcrypt");
        });

        test("InvalidHashFormatError carries the offending input verbatim — even when truncated in the message", () => {
            // The full input is preserved on the property; only the
            // human message clips it. Diagnostic tooling that pivots
            // on `.input` therefore sees the unclipped value.
            const longInput = "$argon2id$" + "x".repeat(200);
            const error = new InvalidHashFormatError(longInput, "ran off the end");
            expect(error.input).toBe(longInput);
            // The message is truncated for readability (an attacker
            // could otherwise push a megabyte of garbage into the log)
            // — verify the truncation marker appears.
            expect(error.message).toContain("…");
            expect(error.message).toContain("ran off the end");
        });

        test("HashingConfigMissingError carries the missing key and points the developer at the template", () => {
            const error = new HashingConfigMissingError("hashing.argon2id");
            expect(error.missingKey).toBe("hashing.argon2id");
            expect(error.message).toContain("hashing.argon2id");
            expect(error.message).toContain("config/hashing.ts");
        });

        test("CalibrationFailedError carries the target + ceiling so the failure mode is actionable", () => {
            const error = new CalibrationFailedError(150, 32);
            expect(error.targetMs).toBe(150);
            expect(error.maxMemoryMb).toBe(32);
            // The message must surface both settings so the developer
            // knows which lever to pull.
            expect(error.message).toContain("150ms");
            expect(error.message).toContain("32 MiB");
        });

        test("InvalidEncodingError carries the rejected value and lists the three valid encodings", () => {
            const error = new InvalidEncodingError("rot13");
            expect(error.encoding).toBe("rot13");
            expect(error.message).toContain("rot13");
            expect(error.message).toContain("hex");
            expect(error.message).toContain("base64");
            expect(error.message).toContain("base64url");
        });
    });

    describe("cause chaining for diagnostic traces", () => {
        test("HashingConfigMissingError preserves a cause Error through ErrorOptions", () => {
            // The framework's exception reporter walks `.cause` to
            // render the originating error too. Every constructor
            // accepts `{ cause }` so that chain survives boundaries.
            const cause = new Error("file not found");
            const error = new HashingConfigMissingError("hashing.default", { cause });
            expect(error.cause).toBe(cause);
        });

        test("CalibrationFailedError preserves a cause Error", () => {
            const cause = new Error("oom");
            const error = new CalibrationFailedError(200, 64, { cause });
            expect(error.cause).toBe(cause);
        });
    });
});
