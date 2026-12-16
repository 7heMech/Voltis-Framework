import { describe, expect, test } from "bun:test";

import { InvalidSignedTokenError } from "#voltis/modules/Encryption/Errors/InvalidSignedTokenError";
import { KeyFingerprint } from "#voltis/modules/Encryption/Internal/KeyFingerprint";
import { SignedTokenSerializer } from "#voltis/modules/Encryption/Internal/SignedTokenSerializer";

/**
 * Asserts that `action` throws an `InvalidSignedTokenError` whose
 * `.reason` is exactly `expectedReason`. Pinning the reason — not just
 * `.ok === false` / "some error thrown" — is what keeps each rejection
 * test bound to the specific validator it names.
 */
function expectReason(action: () => unknown, expectedReason: string): void
{
    expect(action).toThrow(InvalidSignedTokenError);

    try
    {
        action();
        throw new Error("unreachable — the action was expected to throw");
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(InvalidSignedTokenError);
        expect((error as InvalidSignedTokenError).reason).toBe(expectedReason);
    }
}

/**
 * `SignedTokenSerializer` is the pure (no-crypto) codec for Lockbox
 * signed tokens. The wire format is:
 *
 *     vs1.<kid>.<base64url(value)>.<base64url(mac)>
 *
 * `encode` joins the parts; `decode` performs *structural* validation
 * only (segment count, scheme, kid length, a non-empty mac, and
 * that value/mac are well-formed base64url). It never authenticates —
 * the MAC comparison is the manager's job. These tests pin both the
 * happy-path shape and every structural rejection path to its exact
 * `InvalidSignedTokenError.reason`, so a regression that fires the
 * wrong validator (or stops firing one) is caught rather than passing
 * on a coincidental `throw`.
 */
describe("SignedTokenSerializer", () =>
{
    // A canonical, well-formed token reused across the happy-path tests.
    // kid = 16 hex chars; value = base64url("hello"); mac = base64url(0xDEADBEEF).
    const validKid = "00112233aabbccdd";
    const helloEncodedValue = Buffer.from("hello", "utf-8").toString("base64url"); // "aGVsbG8"
    const sampleMac = Buffer.from([0xde, 0xad, 0xbe, 0xef]).toString("base64url"); // "3q2-7w"

    describe("encode", () =>
    {
        test("joins the parts into the `vs1.<kid>.<value>.<mac>` wire format", () =>
        {
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: helloEncodedValue,
                mac: sampleMac,
            });

            expect(token).toBe("vs1.00112233aabbccdd.aGVsbG8.3q2-7w");
        });

        test("uses the documented `vs1` scheme marker as the first segment", () =>
        {
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: helloEncodedValue,
                mac: sampleMac,
            });

            expect(token.split(".")[0]).toBe("vs1");
            expect(SignedTokenSerializer.SCHEME).toBe("vs1");
        });

        test("emits exactly four dot-delimited segments", () =>
        {
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: helloEncodedValue,
                mac: sampleMac,
            });

            expect(token.split(".")).toHaveLength(4);
        });

        test("is a pure unvalidated join — empty parts produce a bare-delimiter token", () =>
        {
            // encode performs no validation; it is the dumb partner to decode's
            // structural checks. Empty parts therefore yield `vs1...`, a token
            // decode itself would later reject. This pins that the validation
            // lives entirely on the decode side.
            const token = SignedTokenSerializer.encode({ kid: "", encodedValue: "", mac: "" });

            expect(token).toBe("vs1...");
        });

        test("does not escape dots inside a part, so a dotted value yields a token decode rejects as five segments", () =>
        {
            // encode never escapes its inputs: a value segment containing a `.`
            // becomes an extra delimiter. Round-tripping such a token through
            // decode fails the segment-count guard, documenting that the caller
            // is responsible for passing already-base64url-encoded (dot-free)
            // parts into encode.
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: "aGV.sbG8",
                mac: sampleMac,
            });

            expect(token).toBe("vs1.00112233aabbccdd.aGV.sbG8.3q2-7w");
            expectReason(() => SignedTokenSerializer.decode(token), "expected 4 segments, got 5");
        });
    });

    describe("decode of a well-formed token", () =>
    {
        test("returns the kid, the verbatim encoded value, the decoded value Buffer, and the mac", () =>
        {
            const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.3q2-7w");

            expect(decoded.kid).toBe("00112233aabbccdd");
            expect(decoded.encodedValue).toBe("aGVsbG8");
            expect(decoded.mac).toBe("3q2-7w");
            expect(decoded.value).toBeInstanceOf(Buffer);
            expect(decoded.value.toString("utf-8")).toBe("hello");
        });

        test("base64url-decodes the value segment into the original bytes", () =>
        {
            const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.3q2-7w");

            expect(decoded.value.equals(Buffer.from("hello", "utf-8"))).toBe(true);
        });
    });

    describe("round-trip encode -> decode", () =>
    {
        test("recovers the exact value bytes for a plain ASCII payload", () =>
        {
            const value = Buffer.from("the quick brown fox", "utf-8");
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: value.toString("base64url"),
                mac: sampleMac,
            });

            const decoded = SignedTokenSerializer.decode(token);

            expect(decoded.value.equals(value)).toBe(true);
        });

        test("recovers multi-byte unicode (accents + emoji) without corruption", () =>
        {
            // "é" is a 2-byte UTF-8 sequence and the emoji is a 4-byte
            // sequence (a surrogate pair in UTF-16); base64url operates on
            // raw bytes, so the round-trip must be byte-exact.
            const value = Buffer.from("café 🙂", "utf-8");
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: value.toString("base64url"),
                mac: sampleMac,
            });

            const decoded = SignedTokenSerializer.decode(token);

            expect(decoded.value.equals(value)).toBe(true);
            expect(decoded.value.toString("utf-8")).toBe("café 🙂");
        });

        test("preserves the kid byte-for-byte through the round-trip", () =>
        {
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: helloEncodedValue,
                mac: sampleMac,
            });

            expect(SignedTokenSerializer.decode(token).kid).toBe(validKid);
        });

        test("accepts the base64url-specific `-` and `_` characters in both the value and mac segments", () =>
        {
            // The complement to the rejection tests: `-` and `_` are the two
            // characters that distinguish base64url from standard base64 (which
            // uses `+` and `/`). The decoder must ACCEPT them, otherwise it has
            // mistaken the standard alphabet for the url one. Bytes 0xFB 0xFF
            // 0xBF encode to "-_-_" under base64url.
            const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd.-_-_.a_b-");

            expect(decoded.encodedValue).toBe("-_-_");
            expect(decoded.value.equals(Buffer.from("-_-_", "base64url"))).toBe(true);
            expect(decoded.mac).toBe("a_b-");
        });
    });

    describe("rejects malformed input (each pinned to the specific reason)", () =>
    {
        // Every rejection below asserts `InvalidSignedTokenError` AND the
        // path-unique `.reason`, so the test cannot pass by tripping an
        // earlier validator than the one it names.

        describe("empty / non-string input", () =>
        {
            test("an empty string is rejected with the `empty-input` reason", () =>
            {
                expect(() => SignedTokenSerializer.decode("")).toThrow(InvalidSignedTokenError);

                try
                {
                    SignedTokenSerializer.decode("");
                    throw new Error("unreachable — decode should have thrown");
                }
                catch (error)
                {
                    expect(error).toBeInstanceOf(InvalidSignedTokenError);
                    expect((error as InvalidSignedTokenError).reason).toBe("empty-input");
                }
            });

            test("a non-string value is rejected with the `empty-input` reason rather than crashing on `.split`", () =>
            {
                // The guard checks `typeof token !== "string"` first, so a
                // number never reaches `.split(".")` and never produces a
                // raw TypeError — it fails loud as a malformed token.
                try
                {
                    SignedTokenSerializer.decode(123 as unknown as string);
                    throw new Error("unreachable — decode should have thrown");
                }
                catch (error)
                {
                    expect(error).toBeInstanceOf(InvalidSignedTokenError);
                    expect((error as InvalidSignedTokenError).reason).toBe("empty-input");
                }
            });

            test("null and undefined are rejected with `empty-input`, never reaching the property-access on `.length`/`.split`", () =>
            {
                // `null` and `undefined` are the dangerous non-string inputs:
                // accessing `.length` or `.split` on them throws a raw
                // TypeError. The `typeof token !== "string"` guard must catch
                // them first and surface a structured InvalidSignedTokenError.
                // `typeof null === "object"`, so this also exercises the object
                // branch of the same guard.
                expectReason(() => SignedTokenSerializer.decode(null as unknown as string), "empty-input");
                expectReason(() => SignedTokenSerializer.decode(undefined as unknown as string), "empty-input");
                expectReason(() => SignedTokenSerializer.decode({} as unknown as string), "empty-input");
            });
        });

        describe("wrong segment count", () =>
        {
            test("a single segment with no dots at all is rejected naming the actual count", () =>
            {
                // A string with no `.` splits into one element. This pins the
                // far lower bound of the count guard — a bare scheme alone is
                // not a token, even though it carries the right scheme word.
                expectReason(
                    () => SignedTokenSerializer.decode("vs1"),
                    "expected 4 segments, got 1",
                );
            });

            test("a two-segment token (scheme + kid only) is rejected naming the actual count", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd"),
                    "expected 4 segments, got 2",
                );
            });

            test("a three-segment token (missing the mac) is rejected naming the actual count", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8"),
                    "expected 4 segments, got 3",
                );
            });

            test("a five-segment token (an extra trailing segment) is rejected naming the actual count", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.3q2-7w.extra"),
                    "expected 4 segments, got 5",
                );
            });
        });

        describe("unrecognised scheme", () =>
        {
            test("a future-version scheme `vs2` is rejected — and the rejection is the scheme check, not the segment count", () =>
            {
                // The token is otherwise structurally valid (4 segments,
                // 16-char kid, base64url value/mac), so the only thing that
                // can fail is the scheme comparison.
                expectReason(
                    () => SignedTokenSerializer.decode("vs2.00112233aabbccdd.aGVsbG8.3q2-7w"),
                    "unrecognised scheme 'vs2'",
                );
            });

            test("a single-character scheme `x` is rejected naming the offending scheme", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("x.00112233aabbccdd.aGVsbG8.3q2-7w"),
                    "unrecognised scheme 'x'",
                );
            });

            test("an empty scheme segment (leading dot) is rejected naming the empty scheme", () =>
            {
                // ".kid.value.mac" still splits into four segments, so the empty
                // scheme reaches the scheme comparison rather than the count
                // guard — the reason quotes an empty string.
                expectReason(
                    () => SignedTokenSerializer.decode(".00112233aabbccdd.aGVsbG8.3q2-7w"),
                    "unrecognised scheme ''",
                );
            });

            test("the scheme comparison is case-sensitive, so `VS1` is rejected", () =>
            {
                // The scheme is matched with strict `!==` against the lowercase
                // `vs1` marker. An upper-case variant is a different token type,
                // not a tolerated alias — important so the wire format stays a
                // single canonical string.
                expectReason(
                    () => SignedTokenSerializer.decode("VS1.00112233aabbccdd.aGVsbG8.3q2-7w"),
                    "unrecognised scheme 'VS1'",
                );
            });
        });

        describe("kid of the wrong length", () =>
        {
            test("a 15-character kid (one too short) is rejected with the `field-length:kid` reason", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccd.aGVsbG8.3q2-7w"),
                    "field-length:kid",
                );
            });

            test("a 17-character kid (one too long) is rejected with the `field-length:kid` reason", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccddee.aGVsbG8.3q2-7w"),
                    "field-length:kid",
                );
            });

            test("an empty kid (zero length) is rejected by the `field-length:kid` guard, not a missing-field guard", () =>
            {
                // "vs1..value.mac" splits into four segments with a zero-length
                // kid. There is no dedicated missing-field guard for the kid —
                // the length check catches it, so the reason is field-length,
                // not missing-field. Pins which of the two structurally-plausible
                // guards actually fires for an empty kid.
                expectReason(
                    () => SignedTokenSerializer.decode("vs1..aGVsbG8.3q2-7w"),
                    "field-length:kid",
                );
            });

            test("the kid-length check is wired to the single KeyFingerprint constant, not a local literal", () =>
            {
                // Guards against the wire-format constant drifting away from
                // the validator: a kid one shorter than FINGERPRINT_LENGTH_HEX
                // must fail field-length, while one of exactly that length
                // (with otherwise valid segments) must pass the kid gate.
                const tooShortKid = "a".repeat(KeyFingerprint.FINGERPRINT_LENGTH_HEX - 1);
                expectReason(
                    () => SignedTokenSerializer.decode(`vs1.${tooShortKid}.aGVsbG8.3q2-7w`),
                    "field-length:kid",
                );

                const exactKid = "a".repeat(KeyFingerprint.FINGERPRINT_LENGTH_HEX);
                expect(() => SignedTokenSerializer.decode(`vs1.${exactKid}.aGVsbG8.3q2-7w`)).not.toThrow();
            });
        });

        describe("empty value or mac segment", () =>
        {
            test("an empty value segment decodes to an empty Buffer — signing an empty value is legitimate", () =>
            {
                // "vs1.<kid>..<mac>" still splits into 4 segments. An empty value
                // is a valid signed value (e.g. a deliberately cleared cookie),
                // so decode accepts it and yields a zero-length value Buffer; it
                // is only the MAC segment that must be non-empty.
                const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd..3q2-7w");

                expect(decoded.encodedValue).toBe("");
                expect(decoded.value).toHaveLength(0);
                expect(decoded.mac).toBe("3q2-7w");
            });

            test("an empty mac segment is rejected with `missing-field:mac`", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8."),
                    "missing-field:mac",
                );
            });

            test("when both value and mac are empty, the empty MAC is rejected with `missing-field:mac` (the empty value is allowed)", () =>
            {
                // "vs1.<kid>.." has an empty value AND an empty mac. The empty
                // value is accepted, so the rejection comes from the MAC guard —
                // a real MAC is never zero-length. This pins that the MAC, not
                // the value, is the required-non-empty segment.
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.."),
                    "missing-field:mac",
                );
            });
        });

        describe("value segment that is not valid base64url", () =>
        {
            test("a standard-base64 `+` character (outside the base64url alphabet) is rejected with `field-encoding:value`", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGV+G8.3q2-7w"),
                    "field-encoding:value",
                );
            });

            test("a mid-string `=` (padding where padding may not appear) is rejected with `field-encoding:value`", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aG=sbG8.3q2-7w"),
                    "field-encoding:value",
                );
            });

            test("a whitespace character inside the value segment is rejected with `field-encoding:value`", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aG VsbG8.3q2-7w"),
                    "field-encoding:value",
                );
            });

            test("a tab character inside the value segment is rejected with `field-encoding:value`", () =>
            {
                // A horizontal tab is whitespace that some lenient base64
                // decoders silently strip. The round-trip equality check must
                // still reject it — a value carrying control whitespace is not
                // canonical base64url.
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aG\tVsbG8.3q2-7w"),
                    "field-encoding:value",
                );
            });
        });

        describe("mac segment that is not valid base64url", () =>
        {
            test("a standard-base64 `/` character is rejected with `field-encoding:mac`, not `field-encoding:value`", () =>
            {
                // The value segment here is perfectly valid, so the rejection
                // must come from the mac base64url check specifically.
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.3q2/7w"),
                    "field-encoding:mac",
                );
            });

            test("a standard-base64 `+` character is rejected with `field-encoding:mac`", () =>
            {
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.3q2+7w"),
                    "field-encoding:mac",
                );
            });

            test("a mid-string `=` in the mac is rejected with `field-encoding:mac`, not `field-encoding:value`", () =>
            {
                // Mirror of the value mid-`=` case but on the mac segment. The
                // value here is valid, so the rejection must be pinned to the
                // mac base64url check — a regression that stopped validating the
                // mac segment would let this through.
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.3q=-7w"),
                    "field-encoding:mac",
                );
            });

            test("a non-canonical mac that decodes but re-encodes differently is rejected with `field-encoding:mac`", () =>
            {
                // "aGVsbG9" lenient-decodes but re-encodes to "aGVsbG8"; placed in
                // the mac position it must be caught by the mac round-trip check,
                // not the value one (the value segment is canonical here).
                expectReason(
                    () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.aGVsbG9"),
                    "field-encoding:mac",
                );
            });
        });

        test("non-canonical base64url that decodes but does not re-encode to itself is rejected as garbage", () =>
        {
            // "aGVsbG9" (7 chars) is lenient-decodable by Buffer.from but
            // re-encodes to "aGVsbG8" — the round-trip equality check exists
            // precisely to reject this class of genuine garbage that would
            // otherwise slip through as a value.
            expect(Buffer.from("aGVsbG9", "base64url").toString("base64url")).not.toBe("aGVsbG9");

            expectReason(
                () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG9.3q2-7w"),
                "field-encoding:value",
            );
        });
    });

    describe("padding-stripping equivalence in the round-trip check", () =>
    {
        test("a trailing `=` on the value segment is accepted because the equality check strips padding before comparing", () =>
        {
            // Canonical base64url is unpadded, but `Buffer.from(..base64url)`
            // tolerates trailing `=`. The decoder strips trailing padding
            // from the input before comparing the re-encode, so a padded
            // value decodes to the same bytes as its unpadded form.
            const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8=.3q2-7w");

            expect(decoded.value.toString("utf-8")).toBe("hello");
            // The returned encodedValue is the verbatim segment — padding and all.
            expect(decoded.encodedValue).toBe("aGVsbG8=");
        });

        test("a trailing `=` on the mac segment is accepted under the same padding-stripping rule", () =>
        {
            const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.3q2-7w=");

            expect(decoded.mac).toBe("3q2-7w=");
            expect(decoded.value.toString("utf-8")).toBe("hello");
        });

        test("a value of pure padding `=` is accepted and decodes to zero bytes", () =>
        {
            // "=" with its padding removed is "", which matches the empty
            // re-encode of an empty buffer — a boundary where a non-empty
            // segment yields an empty value.
            const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd.=.3q2-7w");

            expect(decoded.value).toHaveLength(0);
            expect(decoded.encodedValue).toBe("=");
        });

        test("a value with two trailing `=` (full padding) is accepted because the strip is greedy", () =>
        {
            // "YQ==" is the padded base64 of a single byte (0x61 = 'a'). The
            // padding strip removes BOTH trailing `=`, so the padded form is
            // accepted and decodes to the one-byte value. A strip that removed
            // only one `=` would reject this.
            const decoded = SignedTokenSerializer.decode("vs1.00112233aabbccdd.YQ==.3q2-7w");

            expect(decoded.value.equals(Buffer.from([0x61]))).toBe(true);
            expect(decoded.encodedValue).toBe("YQ==");
        });

        test("a mid-string `=` followed by trailing `=` is still rejected — only TRAILING padding is stripped", () =>
        {
            // "a=Q==" has a `=` in the middle as well as trailing padding. The
            // padding strip removes only the `=` at the end, so the interior `=`
            // survives into the comparison and breaks the round-trip — the
            // permissive padding rule does not extend to embedded `=`.
            expectReason(
                () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.a=Q==.3q2-7w"),
                "field-encoding:value",
            );
        });

        test.each([
            ["value", (hostileSegment: string) => `vs1.00112233aabbccdd.${hostileSegment}.3q2-7w`],
            ["mac", (hostileSegment: string) => `vs1.00112233aabbccdd.aGVsbG8.${hostileSegment}`],
        ])("rejects a %s segment of a long run of `=` followed by another character within 100ms", (segmentName, buildToken) =>
        {
            // Regression: the padding strip was a regular expression whose
            // time grew with the square of a run of `=` followed by another
            // character, so one signed cookie or signed URL of a few
            // kilobytes held the event loop before the MAC was checked. At
            // this length that pattern took over a second.
            const hostileToken = buildToken("=".repeat(50_000) + "x");

            const startedAt = performance.now();
            expectReason(() => SignedTokenSerializer.decode(hostileToken), `field-encoding:${segmentName}`);
            const elapsedMs = performance.now() - startedAt;

            // expectReason decodes the token twice.
            expect(elapsedMs).toBeLessThan(100);
        });
    });

    describe("value-byte edge cases", () =>
    {
        test("a single high byte (0xFF) round-trips intact", () =>
        {
            const value = Buffer.from([0xff]);
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: value.toString("base64url"),
                mac: sampleMac,
            });

            expect(SignedTokenSerializer.decode(token).value.equals(value)).toBe(true);
        });

        test("a value containing null bytes and the full byte range round-trips intact", () =>
        {
            // base64url is binary-safe: NUL, high bytes, and the sign-bit
            // boundary (0x7F / 0x80) must all survive the codec.
            const value = Buffer.from([0x00, 0x00, 0xff, 0x7f, 0x80]);
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: value.toString("base64url"),
                mac: sampleMac,
            });

            expect(SignedTokenSerializer.decode(token).value.equals(value)).toBe(true);
        });

        test("a very long value (8 KiB) round-trips intact", () =>
        {
            const value = Buffer.alloc(8192, 0xab);
            const token = SignedTokenSerializer.encode({
                kid: validKid,
                encodedValue: value.toString("base64url"),
                mac: sampleMac,
            });

            const decoded = SignedTokenSerializer.decode(token);

            expect(decoded.value).toHaveLength(8192);
            expect(decoded.value.equals(value)).toBe(true);
        });
    });

    describe("the four-way split is unambiguous", () =>
    {
        test("base64url encoding never emits a `.`, so value/mac segments can never bleed into the split", () =>
        {
            // The base64url alphabet is A-Za-z0-9 plus `-` and `_` — no `.`.
            // If it ever did contain a dot, the 4-way split would mis-parse.
            // Sample a wide spread of random byte buffers to assert the
            // alphabet property the decoder's split relies on.
            for (let iteration = 0; iteration < 1000; iteration++)
            {
                const randomBytes = Buffer.from(
                    Array.from({ length: 48 }, () => Math.floor(Math.random() * 256)),
                );

                expect(randomBytes.toString("base64url")).not.toContain(".");
            }
        });

        test("a stray `.` inside what should be the value segment changes the segment count rather than being absorbed", () =>
        {
            // Confirms the consequence of the above: because base64url is
            // dot-free, any literal dot is a delimiter — so a dot in the
            // value position is a 5-segment token, caught by the count guard.
            expectReason(
                () => SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGV.sbG8.3q2-7w"),
                "expected 4 segments, got 5",
            );
        });
    });

    describe("structural-only validation contract", () =>
    {
        test("a kid of the correct length but non-hex characters is accepted — decode validates structure, not hex content", () =>
        {
            // The decoder checks `kid.length` only; it deliberately does not
            // assert the kid is hexadecimal. Authentication and key lookup
            // happen downstream — this documents that the structural decode
            // does not police the kid's character set.
            const decoded = SignedTokenSerializer.decode("vs1.zzzzzzzzzzzzzzzz.aGVsbG8.3q2-7w");

            expect(decoded.kid).toBe("zzzzzzzzzzzzzzzz");
            expect(decoded.value.toString("utf-8")).toBe("hello");
        });

        test("a kid is validated by JS `.length` (UTF-16 code units), so eight surrogate-pair emoji pass the length gate", () =>
        {
            // The kid guard is `kid.length !== FINGERPRINT_LENGTH_HEX`. Eight
            // emoji each occupy two UTF-16 code units, giving a `.length` of 16
            // even though they are only eight Unicode scalar values and zero hex
            // characters. This decodes successfully — sharp proof that the check
            // is a code-unit length test, NOT a hex-character-count or
            // scalar-count test. (Downstream key lookup, not the serializer,
            // rejects a kid that is not a real fingerprint.)
            const emojiKid = "🙂".repeat(8);
            expect(emojiKid.length).toBe(KeyFingerprint.FINGERPRINT_LENGTH_HEX);

            const decoded = SignedTokenSerializer.decode(`vs1.${emojiKid}.aGVsbG8.3q2-7w`);

            expect(decoded.kid).toBe(emojiKid);
            expect(decoded.value.toString("utf-8")).toBe("hello");
        });

        test("a 16-character kid spelled from a prototype-pollution token is returned as plain data and pollutes nothing", () =>
        {
            // A kid whose characters spell `__proto__...` is just a 16-char
            // string to the structural decoder; it is returned verbatim on the
            // plain result object without being interpreted as a property key.
            // Confirms the decoder does not assign the kid into an object under
            // an attacker-controlled key, and the result has exactly the four
            // documented own keys.
            const decoded = SignedTokenSerializer.decode("vs1.__proto__aaaaaaa.aGVsbG8.3q2-7w");

            expect(decoded.kid).toBe("__proto__aaaaaaa");
            expect(Object.keys(decoded)).toEqual(["kid", "encodedValue", "value", "mac"]);
            // The kid travels as a plain own value — it is not used as a key into
            // any object, so the result's prototype is the ordinary Object proto
            // rather than something reachable through the kid string.
            expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
        });

        test("InvalidSignedTokenError carries the path-unique reason on `.reason` and in its message", () =>
        {
            try
            {
                SignedTokenSerializer.decode("vs1.00112233aabbccdd.aGVsbG8.");
                throw new Error("unreachable — decode should have thrown");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(InvalidSignedTokenError);
                const signedTokenError = error as InvalidSignedTokenError;
                expect(signedTokenError.reason).toBe("missing-field:mac");
                expect(signedTokenError.message).toBe("Signed token is malformed: missing-field:mac.");
                expect(signedTokenError.name).toBe("InvalidSignedTokenError");
            }
        });
    });
});
