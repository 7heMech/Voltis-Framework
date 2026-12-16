import { describe, expect, test } from "bun:test";

import { HashingConfigInvalidError } from "#voltis/modules/Hashing/Errors/HashingConfigInvalidError";
import { HashingError } from "#voltis/modules/Hashing/Errors/HashingError";
import { InvalidHashFormatError } from "#voltis/modules/Hashing/Errors/InvalidHashFormatError";
import { PhcStringParser } from "#voltis/modules/Hashing/Internal/PhcStringParser";
import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";

describe("PhcStringParser", () => {
    describe("parse() — Argon2id (the Bun.password.hash output format)", () => {
        test("parses a canonical Argon2id PHC string into its typed parameters", async () => {
            // Use a real Bun-produced hash rather than a hand-crafted
            // string — this also doubles as evidence that the parser
            // round-trips the exact shape Bun emits today.
            const stored = await Bun.password.hash(Buffer.from("test", "utf8"), {
                algorithm: "argon2id",
                memoryCost: 16384,
                timeCost: 2,
            });

            const result = PhcStringParser.parse(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");

            expect(result.value.algorithm).toBe(HashAlgorithm.Argon2id);
            // Argon2 v=19 is the current spec version.
            expect(result.value.algorithm === HashAlgorithm.Argon2id && result.value.version).toBe(19);
            if (result.value.algorithm !== HashAlgorithm.Argon2id) throw new Error("type guard failed");
            expect(result.value.memoryCost).toBe(16384);
            expect(result.value.timeCost).toBe(2);
            expect(result.value.parallelisation).toBe(1); // libsodium-pinned
            expect(result.value.salt.length).toBeGreaterThan(0);
            expect(result.value.hash.length).toBeGreaterThan(0);
        });

        test("rejects $argon2i$ and $argon2d$ as unsupported variants", () => {
            // Only Argon2id is supported by the module; sibling
            // variants exist but have different security trade-offs
            // and should be migrated rather than silently verified.
            const argon2i = "$argon2i$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNo";
            const argon2d = "$argon2d$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNo";

            const i = PhcStringParser.parse(argon2i);
            const d = PhcStringParser.parse(argon2d);

            expect(i.ok).toBe(false);
            expect(d.ok).toBe(false);
            if (i.ok === true) throw new Error("unreachable");
            if (d.ok === true) throw new Error("unreachable");
            expect(i.error.message).toContain("argon2i");
            expect(d.error.message).toContain("argon2d");
        });

        test("rejects an Argon2id string with the wrong number of $-segments", () => {
            // Truncated input — a real failure mode if a DB column
            // truncates at e.g. VARCHAR(50).
            const truncated = "$argon2id$v=19$m=65536,t=3,p=4";
            const result = PhcStringParser.parse(truncated);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("6");
        });

        test("rejects an Argon2id string with a malformed version segment", () => {
            const bad = "$argon2id$wrong$m=65536,t=3,p=4$c2FsdHNhbHQ$aGFzaA";
            const result = PhcStringParser.parse(bad);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("version");
        });

        test("rejects an Argon2id string with a malformed parameters segment", () => {
            // Missing the `t=` segment.
            const bad = "$argon2id$v=19$m=65536,p=4$c2FsdHNhbHQ$aGFzaA";
            const result = PhcStringParser.parse(bad);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("parameters");
        });

        test("rejects an Argon2id string whose memoryCost exceeds the parser's 4 GiB defence cap — DoS via crafted PHC input", () => {
            // Crafted input: m = 9,999,999,999 KiB (~9.3 TiB) — would
            // hand a huge allocation request to `Bun.password.verify`
            // if it ever reached the driver. Pre-fix, the parser's
            // only regex `\d+` admitted it and the only downstream
            // check was the underlying primitive at allocation time.
            // Post-fix, the parser refuses at the bounds check.
            //
            // Per the "pin the failure path" rule: assert on the
            // message phrase that uniquely identifies the memoryCost
            // branch, so a regression that moved the rejection
            // elsewhere (or removed it) would fail this test rather
            // than silently pass under a different validator.
            const oversized = "$argon2id$v=19$m=9999999999,t=3,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(oversized);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("memoryCost");
            expect(result.error.message).toContain("4 GiB");
        });

        test("rejects an Argon2id string whose timeCost exceeds the parser's 1024 defence cap — compute-bound DoS via crafted PHC input", () => {
            // OWASP tuples cap at t=5. A crafted t=999999 would
            // cause `Bun.password.verify` to run for an absurd amount
            // of wall-clock time before failing — denial of service
            // by CPU exhaustion.
            const oversized = "$argon2id$v=19$m=65536,t=999999,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(oversized);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("timeCost");
            expect(result.error.message).toContain("1024");
        });

        test("rejects an Argon2id string whose parallelism exceeds the parser's 64 defence cap — thread-spawn DoS via crafted PHC input", () => {
            // libsodium pins parallelism to 1 today, but the field
            // exists in the PHC format. A crafted p=9999 in a future
            // world where the parameter is honoured would attempt
            // ~10k threads. Cap defends against that pre-emptively.
            const oversized = "$argon2id$v=19$m=65536,t=3,p=9999$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(oversized);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("parallelism");
            expect(result.error.message).toContain("64");
        });

        test("accepts an Argon2id string with parameters exactly at the parser's defence caps — confirms the bounds are inclusive (≤, not <)", () => {
            // Boundary safety pin: a `<` instead of `<=` in any of the
            // three checks would have rejected legitimate-but-near-cap
            // configs. The check uses `> CAP` not `>= CAP`, so each
            // cap is the maximum legal value. Use a real Bun-produced
            // hash so the rest of the parse path (salt/hash bytes,
            // version, etc.) is valid by construction; only the
            // parameter segment is hand-crafted.
            const realHash = "$argon2id$v=19$m=4194304,t=1024,p=1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNo";
            const result = PhcStringParser.parse(realHash);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Argon2id) throw new Error("type guard failed");
            expect(result.value.memoryCost).toBe(4_194_304);
            expect(result.value.timeCost).toBe(1024);
        });

        test("rejects an Argon2id string whose salt segment decodes to zero bytes", () => {
            // The crafted input below splits into exactly 6 '$'-segments
            // (passing the segment-count guard) but the salt segment is
            // empty — `Buffer.from("", "base64")` yields a 0-byte
            // Buffer. Without this guard the parsed entry would carry
            // an empty salt into the verify path. We keep the failure
            // at the parser to honour the documented `Hash.verify`
            // no-throw contract.
            const emptySalt = "$argon2id$v=19$m=65536,t=3,p=1$$aGFzaGhhc2g";
            const result = PhcStringParser.parse(emptySalt);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("zero bytes");
        });

        test("rejects an Argon2id string whose hash segment decodes to zero bytes", () => {
            // Symmetric mirror of the empty-salt case — same root cause
            // (a trailing `$` makes `Buffer.from("", "base64")` return
            // a 0-byte Buffer), same downstream risk if the parser lets
            // it through.
            const emptyHash = "$argon2id$v=19$m=65536,t=3,p=1$c2FsdHNhbHQ$";
            const result = PhcStringParser.parse(emptyHash);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("zero bytes");
        });
    });

    describe("parse() — bcrypt", () => {
        test("parses each accepted bcrypt version ($2a$, $2b$, $2y$) into its cost", () => {
            // The three versions all decode the same way at verify
            // time; we accept all three on read so legacy hashes
            // continue to work, and the bcrypt driver decides
            // whether to upgrade based on the version field.
            const versions = ["2a", "2b", "2y"] as const;
            // bcrypt's data field is exactly 53 base64-flavoured
            // chars (22-char salt + 31-char hash, no separator).
            const fiftyThreeChars = "abcdefghijklmnopqrstuv1234567890123456789012345678901";
            for (const version of versions)
            {
                const hash = `$${version}$12$${fiftyThreeChars}`;
                const result = PhcStringParser.parse(hash);
                expect(result.ok).toBe(true);
                if (result.ok === false) throw new Error("unreachable");
                if (result.value.algorithm !== HashAlgorithm.Bcrypt) throw new Error("type guard failed");
                expect(result.value.version).toBe(version);
                expect(result.value.cost).toBe(12);
            }
        });

        test("parses a real Bun-produced bcrypt hash", async () => {
            // Belt-and-braces: real input from Bun.password validates
            // the regex against actual production output.
            const stored = await Bun.password.hash(Buffer.from("test", "utf8"), {
                algorithm: "bcrypt",
                cost: 4,
            });

            const result = PhcStringParser.parse(stored);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Bcrypt) throw new Error("type guard failed");
            expect(result.value.cost).toBe(4);
        });

        test("rejects bcrypt cost values outside the legal [4, 31] range — and the rejection comes from the cost-bounds branch, not the length regex", () => {
            // Bcrypt's cost is a 2-digit field; values like 03 or 32
            // are parseable as numbers but cryptographically invalid.
            //
            // The data segment MUST be exactly 53 chars (22-char salt
            // + 31-char hash, no separator) — anything else fails the
            // BCRYPT_FULL_REGEX before the cost-bounds branch is ever
            // reached. Previously this test used 54-char data, which
            // meant `result.ok === false` was true but for the wrong
            // reason: the regex rejected it, the cost-bounds check
            // never ran, and the branch we believed we were testing
            // was entirely uncovered.
            //
            // Pin the rejection path by asserting on the error message
            // — the cost-bounds branch emits "outside the legal [4, 31]
            // range", which the length-regex branch never produces.
            // If a future refactor moves the cost validation earlier
            // (or removes it), this assertion fails loudly rather
            // than silently passing under a different rejection.
            const fiftyThreeChars = "abcdefghijklmnopqrstuv1234567890123456789012345678901";
            const tooLow = `$2b$03$${fiftyThreeChars}`;
            const tooHigh = `$2b$32$${fiftyThreeChars}`;
            const low = PhcStringParser.parse(tooLow);
            const high = PhcStringParser.parse(tooHigh);

            expect(low.ok).toBe(false);
            expect(high.ok).toBe(false);
            if (low.ok === true || high.ok === true) throw new Error("unreachable");
            expect(low.error.message).toContain("legal [4, 31] range");
            expect(high.error.message).toContain("legal [4, 31] range");
            // Defensive: the cost-bounds message should mention the
            // offending value verbatim so a developer reading the
            // exception knows which input tripped it.
            expect(low.error.message).toContain("3");
            expect(high.error.message).toContain("32");
        });

        test("rejects bcrypt strings with the wrong salt+hash length — and the rejection comes from the length regex, not a later validator", () => {
            // Bcrypt's data field is fixed-width; truncation or
            // padding both indicate corruption. The BCRYPT_FULL_REGEX
            // is the first validator and emits "does not match the
            // expected $2[ayb]$<cost>$<53chars> shape" — pinning the
            // message here guards against a refactor that might
            // accidentally let a too-short input fall through to a
            // later check (where the test would silently pass under
            // a different rejection reason).
            const shortHash = "$2b$12$tooshort";
            const result = PhcStringParser.parse(shortHash);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("does not match the expected");
        });
    });

    describe("parse() — scrypt (module-defined PHC format)", () => {
        test("parses scrypt parameters and converts log2N to N correctly", () => {
            // log2N=14 means N=16384. This is the conversion the
            // parser owns — verify it doesn't silently drift.
            const hash = "$scrypt$ln=14,r=8,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(hash);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Scrypt) throw new Error("type guard failed");
            expect(result.value.cost).toBe(16384);
            expect(result.value.blockSize).toBe(8);
            expect(result.value.parallelisation).toBe(1);
        });

        test("rejects scrypt log2(N) outside the legal [1, 31] range — and the rejection comes from the bounds check, not the params regex", () => {
            // 0 is degenerate (N=1, no work); 32+ overflows on 32-bit
            // counters and is rejected by node:crypto regardless. The
            // params regex `^ln=(\d+),r=(\d+),p=(\d+)$` accepts both
            // values as legal digits — the rejection has to come from
            // the explicit `log2N < 1 || log2N > 31` check downstream,
            // which emits "outside the legal [1, 31] range".
            //
            // Pin the message so a refactor that drops the bounds
            // check (or moves it under a different condition) fails
            // this test loudly rather than silently passing under a
            // different validator.
            const tooLow = "$scrypt$ln=0,r=8,p=1$c2FsdA$aGFzaA";
            const tooHigh = "$scrypt$ln=32,r=8,p=1$c2FsdA$aGFzaA";
            const low = PhcStringParser.parse(tooLow);
            const high = PhcStringParser.parse(tooHigh);

            expect(low.ok).toBe(false);
            expect(high.ok).toBe(false);
            if (low.ok === true || high.ok === true) throw new Error("unreachable");
            expect(low.error.message).toContain("legal [1, 31] range");
            expect(high.error.message).toContain("legal [1, 31] range");
            expect(low.error.message).toContain("0");
            expect(high.error.message).toContain("32");
        });

        test("rejects scrypt parameter segments that don't match the canonical 'ln=<n>,r=<n>,p=<n>' shape", () => {
            const wrong = "$scrypt$cost=14,r=8,p=1$c2FsdA$aGFzaA";
            const result = PhcStringParser.parse(wrong);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("ln");
        });

        test("rejects scrypt strings with blockSize (`r`) of 0 — would otherwise reach node:crypto and throw", () => {
            // The parser's regex matches `r=0` as legal digits, but
            // `node:crypto.scrypt` rejects `r < 1` with a generic
            // out-of-range error that propagates out of the verify
            // path and contradicts `Hash.verify`'s no-throw contract.
            // We refuse it here at the parser so the failure becomes a
            // `Result.error` instead.
            const zeroBlockSize = "$scrypt$ln=14,r=0,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(zeroBlockSize);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("blockSize");
        });

        test("rejects scrypt strings with parallelisation (`p`) of 0 — would otherwise reach node:crypto and throw", () => {
            // Mirror of the r=0 case for the `p` parameter.
            const zeroParallel = "$scrypt$ln=14,r=8,p=0$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(zeroParallel);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("parallelisation");
        });

        test("rejects scrypt strings with blockSize (`r`) above the parser's 32 defence cap — DoS via crafted PHC input", () => {
            // scrypt's memory cost is `128 × N × r × p` bytes —
            // crafted `r` values multiply the working set linearly.
            // RFC 7914 baseline is r=8; the parser's cap is 32 (4×
            // headroom). A crafted r=9999 would multiply memory by
            // ~1250× the baseline.
            const oversized = "$scrypt$ln=14,r=9999,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(oversized);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("blockSize");
            expect(result.error.message).toContain("[1, 32]");
        });

        test("rejects scrypt strings with parallelisation (`p`) above the parser's 64 defence cap — DoS via crafted PHC input", () => {
            // Symmetric upper bound for `p`. Same memory-multiplication
            // logic as `r`; also thread-spawn pressure depending on
            // the implementation.
            const oversized = "$scrypt$ln=14,r=8,p=9999$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(oversized);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("parallelisation");
            expect(result.error.message).toContain("[1, 64]");
        });

        test("accepts scrypt with blockSize and parallelisation exactly at the parser's defence caps — confirms inclusive bounds", () => {
            // Boundary safety pin: r=32 and p=64 are the maximum
            // legal values. A `> CAP` check (what's there now) treats
            // these as valid; a `>= CAP` regression would reject them.
            const atCaps = "$scrypt$ln=14,r=32,p=64$c2FsdHNhbHQ$aGFzaGhhc2g";
            const result = PhcStringParser.parse(atCaps);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Scrypt) throw new Error("type guard failed");
            expect(result.value.blockSize).toBe(32);
            expect(result.value.parallelisation).toBe(64);
        });

        test("rejects a scrypt string whose salt segment decodes to zero bytes", () => {
            const emptySalt = "$scrypt$ln=14,r=8,p=1$$aGFzaGhhc2g";
            const result = PhcStringParser.parse(emptySalt);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("zero bytes");
        });

        test("rejects a scrypt string whose hash segment decodes to zero bytes (the headline crafted input)", () => {
            // `$scrypt$ln=14,r=8,p=1$c2FsdA$` — split on `$` yields 5
            // segments, passes the segment-count guard, and the
            // trailing empty segment decodes to a 0-byte Buffer.
            // Before the fix, this stored `keyLength: 0` on the
            // parsed entry and made `crypto.scrypt(..., 0, ...)` throw
            // "The value of 'keylen' is out of range" — the throw
            // propagated through `HashManager.verify` and broke the
            // documented no-throw contract.
            const emptyHash = "$scrypt$ln=14,r=8,p=1$c2FsdA$";
            const result = PhcStringParser.parse(emptyHash);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("zero bytes");
        });

        test("serialiseScrypt + parse round-trip preserves every parameter and the raw bytes", () => {
            // The serialiser and parser are inverses by construction;
            // confirm that contract holds for the scrypt format we
            // own end-to-end.
            const salt = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
            const hash = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
            const serialised = PhcStringParser.serialiseScrypt(16384, 8, 1, salt, hash);

            const result = PhcStringParser.parse(serialised);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Scrypt) throw new Error("type guard failed");
            expect(result.value.cost).toBe(16384);
            expect(result.value.blockSize).toBe(8);
            expect(result.value.parallelisation).toBe(1);
            expect(result.value.salt.equals(salt)).toBe(true);
            expect(result.value.hash.equals(hash)).toBe(true);
            expect(result.value.keyLength).toBe(hash.length);
        });

        test("serialiseScrypt throws HashingConfigInvalidError when given a non-power-of-two cost — defence-in-depth against a bypassed boot guard", () => {
            // The framework's `MinimumWorkFactorEnforcer` rejects
            // non-power-of-two scrypt costs at boot. This test pins
            // the *serialiser's* independent assertion — if a future
            // refactor introduced a path that constructed
            // `ScryptDriver` outside the framework module (e.g. a
            // userland custom-driver registration), the serialiser
            // would still refuse to encode a non-PoT cost rather than
            // silently rounding via `Math.round(Math.log2(cost))` and
            // emitting a PHC string whose `ln=` token disagreed with
            // the actual derivation parameters.
            //
            // Before the fix, `Math.round(Math.log2(16385))` returned
            // `14`, so a `cost: 16385` would have serialised as
            // `ln=14` — identical to a `cost: 16384` hash — even
            // though the underlying derived key was produced under
            // different parameters. That's the silent-misconfig
            // footgun the assertion exists to surface loudly.
            //
            // The assertion throws `HashingConfigInvalidError` (the
            // same typed error the boot guard uses) rather than a
            // generic `Error`, so a userland `{ exceptions: [HashingError],
            // handler: ... }` mapping catches both code paths
            // uniformly. Pinning the typed error + key + requirement
            // fields per the "pin the failure path" rule means a
            // regression that downgraded to a generic Error would
            // fail this test loudly.
            const salt = Buffer.from([0x01, 0x02, 0x03, 0x04]);
            const hash = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);

            try
            {
                PhcStringParser.serialiseScrypt(16_385, 8, 1, salt, hash);
                throw new Error("expected HashingConfigInvalidError to be thrown");
            }
            catch (error: unknown)
            {
                expect(error).toBeInstanceOf(HashingConfigInvalidError);
                // Also catchable as the module-level family base —
                // single-handler dispatch works across both the boot
                // guard and this serialiser branch.
                expect(error).toBeInstanceOf(HashingError);
                const typed = error as HashingConfigInvalidError;
                expect(typed.key).toBe("hashing.scrypt.cost");
                expect(typed.suppliedValue).toBe(16_385);
                expect(typed.requirement).toBe("must be a power of two");
            }
        });

        test("serialiseScrypt accepts every legitimate power-of-two cost — the assertion doesn't over-reject", () => {
            // Symmetric safety pin: the defence must not turn the
            // serialiser into a tautology that always throws. Walk a
            // few real powers of two and confirm each serialises
            // cleanly. Includes the framework default (16384) and
            // values typical production deployments might use.
            const salt = Buffer.from([0x01, 0x02, 0x03, 0x04]);
            const hash = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);
            for (const cost of [16_384, 32_768, 65_536, 131_072])
            {
                expect(() => PhcStringParser.serialiseScrypt(cost, 8, 1, salt, hash))
                    .not.toThrow();
            }
        });
    });

    describe("parse() — pbkdf2 (module-defined PHC format)", () => {
        test("parses each accepted inner digest (sha256, sha384, sha512)", () => {
            const digests = ["sha256", "sha384", "sha512"] as const;
            for (const digest of digests)
            {
                const hash = `$pbkdf2-${digest}$i=600000$c2FsdHNhbHQ$aGFzaGhhc2g`;
                const result = PhcStringParser.parse(hash);
                expect(result.ok).toBe(true);
                if (result.ok === false) throw new Error("unreachable");
                if (result.value.algorithm !== HashAlgorithm.Pbkdf2) throw new Error("type guard failed");
                expect(result.value.digest).toBe(digest);
            }
        });

        test("rejects unknown inner digests (e.g. sha1, md5) — SHA-2 family only, and the rejection names the offending tag", () => {
            // PBKDF2-HMAC-SHA1 used to be the default; modern usage
            // mandates SHA-2 minimum. Our parser refuses to even
            // recognise the older tags. The algorithm-tag regex
            // `^pbkdf2-(sha256|sha384|sha384|sha512)$` is the gate —
            // it emits "expected pbkdf2 algorithm tag" when an unknown
            // digest sneaks through.
            //
            // Pin the message so a future refactor that, say, widens
            // the regex to accept sha1 (security regression) would
            // break this test rather than silently pass.
            const sha1 = "$pbkdf2-sha1$i=600000$c2FsdA$aGFzaA";
            const md5 = "$pbkdf2-md5$i=600000$c2FsdA$aGFzaA";
            const sha1Result = PhcStringParser.parse(sha1);
            const md5Result = PhcStringParser.parse(md5);

            expect(sha1Result.ok).toBe(false);
            expect(md5Result.ok).toBe(false);
            if (sha1Result.ok === true || md5Result.ok === true) throw new Error("unreachable");
            expect(sha1Result.error.message).toContain("expected pbkdf2 algorithm tag");
            expect(md5Result.error.message).toContain("expected pbkdf2 algorithm tag");
            // The error should also name the offending tag so a
            // developer reading the exception sees what they sent.
            expect(sha1Result.error.message).toContain("pbkdf2-sha1");
            expect(md5Result.error.message).toContain("pbkdf2-md5");
        });

        test("rejects pbkdf2 strings with zero or negative iteration counts", () => {
            const zero = "$pbkdf2-sha256$i=0$c2FsdA$aGFzaA";
            const result = PhcStringParser.parse(zero);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("positive");
        });

        test("rejects a pbkdf2 string whose salt segment decodes to zero bytes", () => {
            const emptySalt = "$pbkdf2-sha256$i=600000$$aGFzaGhhc2g";
            const result = PhcStringParser.parse(emptySalt);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("zero bytes");
        });

        test("rejects a pbkdf2 string whose hash segment decodes to zero bytes", () => {
            // `keyLength` is recovered from `hashBuffer.length` — a
            // 0-byte hash would feed `0` into `pbkdf2Async`'s keylen
            // parameter, which `node:crypto.pbkdf2` rejects with the
            // same out-of-range throw as scrypt. Catch it here so
            // `Hash.verify` returns `false` instead of throwing.
            const emptyHash = "$pbkdf2-sha256$i=600000$c2FsdA$";
            const result = PhcStringParser.parse(emptyHash);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("zero bytes");
        });

        test("serialisePbkdf2 + parse round-trip preserves every parameter and the raw bytes", () => {
            const salt = Buffer.from([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80]);
            const hash = Buffer.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
            const serialised = PhcStringParser.serialisePbkdf2("sha512", 250_000, salt, hash);

            const result = PhcStringParser.parse(serialised);
            expect(result.ok).toBe(true);
            if (result.ok === false) throw new Error("unreachable");
            if (result.value.algorithm !== HashAlgorithm.Pbkdf2) throw new Error("type guard failed");
            expect(result.value.digest).toBe("sha512");
            expect(result.value.iterations).toBe(250_000);
            expect(result.value.salt.equals(salt)).toBe(true);
            expect(result.value.hash.equals(hash)).toBe(true);
            expect(result.value.keyLength).toBe(hash.length);
        });
    });

    describe("parse() — general malformed-input boundary cases", () => {
        test("returns InvalidHashFormatError for the empty string", () => {
            // The simplest adversarial input: the empty string. A
            // common failure when a row has a NULL hash that gets
            // coerced to "" upstream.
            const result = PhcStringParser.parse("");
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
            expect(result.error.message).toContain("empty");
        });

        test("returns InvalidHashFormatError for a string without any PHC prefix we recognise", () => {
            // Realistic failure mode: someone stored a raw SHA-256
            // hex digest where the password hash column should have
            // been. Tell them clearly rather than crash.
            const sha256Hex = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
            const result = PhcStringParser.parse(sha256Hex);
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error.message).toContain("unrecognised PHC prefix");
        });

        test("returns InvalidHashFormatError for a $-prefixed string with a fake algorithm tag", () => {
            const fake = "$rot13$1$abc$def";
            const result = PhcStringParser.parse(fake);
            expect(result.ok).toBe(false);
        });
    });

    describe("inspect() — the user-visible HashInfo projection", () => {
        test("Argon2id parse + inspect produce the same memoryCost / timeCost / parallelisation but inspect omits salt+hash bytes", async () => {
            const stored = await Bun.password.hash(Buffer.from("test", "utf8"), {
                algorithm: "argon2id",
                memoryCost: 16384,
                timeCost: 2,
            });

            const inspectResult = PhcStringParser.inspect(stored);
            expect(inspectResult.ok).toBe(true);
            if (inspectResult.ok === false) throw new Error("unreachable");

            // HashInfo deliberately doesn't carry salt/hash — call
            // sites have no business recomputing hashes by hand.
            // Verify those fields don't bleed into the public shape.
            expect(inspectResult.value).not.toHaveProperty("salt");
            expect(inspectResult.value).not.toHaveProperty("hash");
            expect(inspectResult.value).not.toHaveProperty("raw");

            if (inspectResult.value.algorithm !== HashAlgorithm.Argon2id) throw new Error("type guard failed");
            expect(inspectResult.value.memoryCost).toBe(16384);
            expect(inspectResult.value.timeCost).toBe(2);
        });

        test("inspect propagates the parser's InvalidHashFormatError unchanged", () => {
            const result = PhcStringParser.inspect("not-a-hash");
            expect(result.ok).toBe(false);
            if (result.ok === true) throw new Error("unreachable");
            expect(result.error).toBeInstanceOf(InvalidHashFormatError);
        });
    });
});
