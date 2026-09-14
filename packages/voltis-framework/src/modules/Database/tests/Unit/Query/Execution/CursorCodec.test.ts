import { describe, expect, test } from "bun:test";

import { CursorCodec } from "@voltis/modules/Database/Query/Execution/CursorCodec";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { InvalidCursorError } from "@voltis/modules/Database/Errors/InvalidCursorError";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { withEncryption } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { CursorPayload } from "@voltis/modules/Database/Query/Execution/Types/CursorPayload";
import type { MakeEncryptionManagerOverrides } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * Minting and reading keyset cursors. Two contracts run through every
 * case below.
 *
 * A cursor carries a temporal boundary as the server's own text — the
 * string cell — never as a datetime primitive: the primitives hold
 * milliseconds, the column holds microseconds, and a boundary that
 * travelled as one would repeat or skip the rows sharing its
 * millisecond.
 *
 * And every way a token can be wrong is ONE answer. Which check a
 * token failed — decryption, signature, JSON, a field's domain, the
 * fingerprint — is exactly what someone probing cursors wants to
 * learn, so the refusal is a single `InvalidCursorError` carrying no
 * cause, and the tests are written to pin that sameness rather than
 * to distinguish the paths behind it.
 */

const FINGERPRINT = "0123456789abcdef";

/** The plain mode needs no lockbox, so an empty container serves. */
function plainCodec(): CursorCodec
{
    return new CursorCodec(createTestServiceContainer(), CursorProtection.Plain);
}

async function encodePlain(cells: readonly DatabaseValue[]): Promise<string>
{
    return await plainCodec().encode({ cells, direction: "after", inclusive: false }, FINGERPRINT, CursorProtection.Plain);
}

function plainToken(payload: unknown): string
{
    return Buffer.from(new TextEncoder().encode(JSON.stringify(payload))).toString("base64url");
}

/** A well-formed payload, for the cases that vary exactly one field of it. */
function basePayload(): CursorPayload
{
    return { version: 1, fingerprint: FINGERPRINT, direction: "after", inclusive: false, cells: [] };
}

/** A codec over a container carrying a real Encryption manager — what the protected modes need. */
function protectedCodec(overrides: MakeEncryptionManagerOverrides = {}): CursorCodec
{
    return new CursorCodec(
        withEncryption(createTestServiceContainer(), overrides),
        CursorProtection.Encrypted
    );
}

const PREVIOUS_KEY = `base64:${Buffer.alloc(32, 0x11).toString("base64")}`;
const CURRENT_KEY = `base64:${Buffer.alloc(32, 0x22).toString("base64")}`;

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}

describe("CursorCodec", () => {
    describe("a temporal boundary never rides a cursor as a datetime primitive", () => {
        test.each([
            ["Instant", Instant.fromIso("2026-01-01T12:00:00.123Z")],
            ["LocalDate", LocalDate.parse("2026-01-01")],
            ["LocalDateTime", LocalDateTime.parse("2026-01-01T12:00:00.123")],
            ["LocalTime", LocalTime.parse("12:00:00.123")],
            ["Date", new Date("2026-01-01T12:00:00.123Z")],
        ])("Regression: a %s cell is refused at mint time, naming the typed forms that carry a boundary as text", async (_kind, value) => {
            const rejection = await encodePlain([value as DatabaseValue]).then(
                (): unknown => null,
                (failure: unknown): unknown => failure
            );

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("must travel as the server's own text");
            expect((rejection as QueryBuildError).message).toContain("cast()");
        });

        test("the text a temporal key's boundary now travels as round-trips exactly, microseconds included", async () => {
            const boundaryText = "2026-01-01 12:00:00.123456+00";
            const token = await encodePlain([boundaryText, 42]);
            const decoded = await plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain);

            expect(decoded.direction).toBe("after");
            expect(decoded.cells).toEqual([boundaryText, 42]);
        });

        test("a payload carrying one of the former temporal cell tags is not a cursor any more — refused as InvalidCursorError, like any bad token", async () => {
            const legacyToken = plainToken({
                version: 1,
                fingerprint: FINGERPRINT,
                direction: "after",
                inclusive: false,
                cells: [{ t: "instant", v: "2026-01-01T12:00:00.123Z" }],
            });
            const rejection = await plainCodec().decode(legacyToken, FINGERPRINT, CursorProtection.Plain).then(
                (): unknown => null,
                (failure: unknown): unknown => failure
            );

            expect(rejection).toBeInstanceOf(InvalidCursorError);
        });
    });

    describe("what a boundary may be made of", () => {
        test.each([
            ["a null cell — a nullable key is refused by the walk, but the codec's own domain admits it", null],
            ["text", "ada@example.com"],
            ["text carrying an astral character", "🙂 boundary"],
            ["text carrying a NUL", "a\x00b"],
            ["a number", 42],
            ["a fractional number", 0.1],
            ["a number past the safe-integer range, which JSON writes in exponential form", 1e21],
            ["a boolean", true],
            ["a bigint at the signed 64-bit ceiling", 9_223_372_036_854_775_807n],
            ["a bigint at the signed 64-bit floor", -9_223_372_036_854_775_808n],
        ])("%s round-trips as the value it was", async (_label, cell) => {
            const token = await encodePlain([cell as DatabaseValue]);
            const decoded = await plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain);

            expect(decoded.cells).toEqual([cell as DatabaseValue]);
        });

        test("a NUL in a text cell survives as the code point it was, not as a truncation", async () => {
            const token = await encodePlain(["a\x00b"]);
            const [cell] = (await plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain)).cells;

            expect(typeof cell).toBe("string");
            expect((cell as string).length).toBe(3);
            expect((cell as string).charCodeAt(1)).toBe(0);
        });

        test("a negative zero rides as zero — JSON has no signed zero, and the two are the same boundary to the server", async () => {
            const token = await encodePlain([-0]);
            const [cell] = (await plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain)).cells;

            expect(cell).toBe(0);
            expect(Object.is(cell, -0)).toBe(false);
        });

        test("the direction and the inclusive flag ride the payload — a cursor's side is load-bearing, not a caller's convention", async () => {
            const token = await plainCodec().encode(
                { cells: [7], direction: "before", inclusive: true },
                FINGERPRINT,
                CursorProtection.Plain
            );
            const decoded = await plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain);

            expect(decoded).toEqual({ cells: [7], direction: "before", inclusive: true });
        });

        test("a composite boundary keeps its cells in order — the row comparison depends on it", async () => {
            const token = await encodePlain(["2026-01-01 12:00:00.123456+00", 42, "tail"]);

            expect((await plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain)).cells)
                .toEqual(["2026-01-01 12:00:00.123456+00", 42, "tail"]);
        });
    });

    describe("what a boundary may NOT be made of — refused at mint, where the caller can still act on it", () => {
        test("a text cell exactly at the byte cap is minted; one byte over is refused, naming the remedy", async () => {
            // The cap is UTF-8 BYTES, not code units: 1 024 four-byte
            // emoji sit exactly on it, and a 1 025th does not.
            const atTheCap = "🙂".repeat(CursorCodec.MAX_STRING_CELL_BYTES / 4);

            expect(Buffer.byteLength(atTheCap, "utf8")).toBe(CursorCodec.MAX_STRING_CELL_BYTES);
            await expect(encodePlain([atTheCap])).resolves.toBeString();

            const rejection = await captureRejection(() => encodePlain([`${atTheCap}🙂`]));

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("cannot ride a cursor — order by a shorter key");
        });

        test.each([
            ["NaN", Number.NaN],
            ["positive infinity", Number.POSITIVE_INFINITY],
            ["negative infinity", Number.NEGATIVE_INFINITY],
        ])("%s is refused — a boundary that cannot be written cannot be read back", async (_label, value) => {
            const rejection = await captureRejection(() => encodePlain([value]));

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("must be a finite number to ride a cursor");
        });

        test.each([
            ["a document", { id: 1 } as unknown as DatabaseValue],
            ["an array", [1, 2] as unknown as DatabaseValue],
            ["a byte string", new Uint8Array([1, 2]) as unknown as DatabaseValue],
        ])("%s is refused — a boundary is a key's value, never a structure", async (_label, value) => {
            const rejection = await captureRejection(() => encodePlain([value]));

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("must be a scalar");
        });
    });

    describe("every way a token can be wrong is ONE answer — the mode never leaks through the error", () => {
        test("the length cap is applied BEFORE any mode inspects the token, protected modes included", async () => {
            // The proof is the container: it holds no Encryption module,
            // so a token that reached the lockbox would fail with a
            // wiring error instead of the refusal asserted here.
            const overlongToken = "a".repeat(CursorCodec.MAX_TOKEN_LENGTH + 1);

            for (const protection of [CursorProtection.Plain, CursorProtection.Signed, CursorProtection.Encrypted])
            {
                const codec = new CursorCodec(createTestServiceContainer(), protection);

                expect(await captureRejection(() => codec.decode(overlongToken, FINGERPRINT, protection)))
                    .toBeInstanceOf(InvalidCursorError);
            }
        });

        test("a refusal carries no cause — which check a token failed is exactly what a prober wants to learn", async () => {
            const rejection = await captureRejection(() => plainCodec().decode("!!!", FINGERPRINT, CursorProtection.Plain));

            expect(rejection).toBeInstanceOf(InvalidCursorError);
            expect((rejection as InvalidCursorError).cause).toBeUndefined();
        });

        test.each([
            ["an empty token", ""],
            ["a token outside the base64url alphabet", "not a token!"],
            ["base64url of bytes that are not well-formed UTF-8", Buffer.from([0xff, 0xfe]).toString("base64url")],
            ["base64url of text that is not JSON", Buffer.from("not json", "utf8").toString("base64url")],
        ])("%s is refused", async (_label, token) => {
            expect(await captureRejection(() => plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain)))
                .toBeInstanceOf(InvalidCursorError);
        });

        test.each([
            ["a payload that is an array rather than an object", []],
            ["a payload of another version", { ...basePayload(), version: 2 }],
            ["a fingerprint of the wrong length", { ...basePayload(), fingerprint: "0123" }],
            ["a direction outside the two the walk knows", { ...basePayload(), direction: "sideways" }],
            ["a non-boolean inclusive flag", { ...basePayload(), inclusive: "yes" }],
            ["cells that are not an array", { ...basePayload(), cells: { first: 1 } }],
            ["a cell that is not a tagged object", { ...basePayload(), cells: [42] }],
            ["a cell carrying an unknown tag", { ...basePayload(), cells: [{ t: "buffer", v: "AA" }] }],
            ["a number cell that is not finite", { ...basePayload(), cells: [{ t: "number", v: "Infinity" }] }],
            ["a bigint cell that is not digits", { ...basePayload(), cells: [{ t: "bigint", v: "12n" }] }],
            ["a bigint cell longer than the pattern allows", { ...basePayload(), cells: [{ t: "bigint", v: "1".repeat(21) }] }],
            ["a null cell carrying a value it should not have", { ...basePayload(), cells: [{ t: "null", v: 1 }] }],
        ])("%s is refused", async (_label, payload) => {
            expect(await captureRejection(() => plainCodec().decode(plainToken(payload), FINGERPRINT, CursorProtection.Plain)))
                .toBeInstanceOf(InvalidCursorError);
        });

        test("a text cell over the byte cap is refused at DECODE too — a hand-built token cannot smuggle one past the mint-time guard", async () => {
            const overlongCell = "🙂".repeat(CursorCodec.MAX_STRING_CELL_BYTES / 4 + 1);
            const token = plainToken({ ...basePayload(), cells: [{ t: "string", v: overlongCell }] });

            expect(await captureRejection(() => plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain)))
                .toBeInstanceOf(InvalidCursorError);
        });

        test("a payload carrying a prototype-pollution key is refused rather than sanitised", async () => {
            // Written as raw JSON text: an object literal with a
            // `__proto__` key would set the prototype instead of
            // carrying the own property a hostile token would.
            const hostileJson = "{\"version\":1,\"fingerprint\":\"" + FINGERPRINT + "\",\"direction\":\"after\","
                + "\"inclusive\":false,\"cells\":[],\"__proto__\":{\"polluted\":true}}";
            const token = Buffer.from(new TextEncoder().encode(hostileJson)).toString("base64url");

            expect(await captureRejection(() => plainCodec().decode(token, FINGERPRINT, CursorProtection.Plain)))
                .toBeInstanceOf(InvalidCursorError);
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        });

        test("a token minted for a DIFFERENT query shape is refused — the fingerprint is checked after the payload reads", async () => {
            const token = await encodePlain([7]);

            expect(await captureRejection(() => plainCodec().decode(token, "fedcba9876543210", CursorProtection.Plain)))
                .toBeInstanceOf(InvalidCursorError);
        });
    });

    describe("the protected modes", () => {
        test("a signed token round-trips, and its payload stays READABLE — signing answers forgery, not disclosure", async () => {
            const codec = protectedCodec();
            const token = await codec.encode(
                { cells: ["ada@example.com"], direction: "after", inclusive: false },
                FINGERPRINT,
                CursorProtection.Signed
            );

            expect(await codec.decode(token, FINGERPRINT, CursorProtection.Signed))
                .toEqual({ cells: ["ada@example.com"], direction: "after", inclusive: false });

            // A signed token carries its payload in the clear, between
            // the key id and the signature.
            const [, , payloadSegment] = token.split(".");

            expect(Buffer.from(payloadSegment, "base64url").toString("utf8")).toContain("ada@example.com");
        });

        test("an encrypted token round-trips, and its payload is NOT readable", async () => {
            const codec = protectedCodec();
            const token = await codec.encode(
                { cells: ["ada@example.com"], direction: "before", inclusive: true },
                FINGERPRINT,
                CursorProtection.Encrypted
            );

            expect(await codec.decode(token, FINGERPRINT, CursorProtection.Encrypted))
                .toEqual({ cells: ["ada@example.com"], direction: "before", inclusive: true });
            expect(token).not.toContain("ada@example.com");
            expect(Buffer.from(token, "base64url").toString("utf8")).not.toContain("ada@example.com");
        });

        test.each([
            ["signed", CursorProtection.Signed],
            ["encrypted", CursorProtection.Encrypted],
        ])("a tampered %s token is refused", async (_label, protection) => {
            const codec = protectedCodec();
            const token = await codec.encode({ cells: [7], direction: "after", inclusive: false }, FINGERPRINT, protection);
            const tampered = `${token.slice(0, -2)}${token.slice(-2) === "AA" ? "BB" : "AA"}`;

            expect(await captureRejection(() => codec.decode(tampered, FINGERPRINT, protection)))
                .toBeInstanceOf(InvalidCursorError);
        });

        test.each([
            ["signed", CursorProtection.Signed],
            ["encrypted", CursorProtection.Encrypted],
        ])("a PLAIN token presented to the %s mode is refused — a caller cannot opt itself out of protection", async (_label, protection) => {
            const codec = protectedCodec();
            const plain = await encodePlain([7]);

            expect(await captureRejection(() => codec.decode(plain, FINGERPRINT, protection)))
                .toBeInstanceOf(InvalidCursorError);
        });

        test.each([
            ["signed", CursorProtection.Signed],
            ["encrypted", CursorProtection.Encrypted],
        ])("a %s token is bound to its query shape by the AAD, so an intact token cannot be replayed against another query", async (_label, protection) => {
            const codec = protectedCodec();
            const token = await codec.encode({ cells: [7], direction: "after", inclusive: false }, FINGERPRINT, protection);

            expect(await captureRejection(() => codec.decode(token, "fedcba9876543210", protection)))
                .toBeInstanceOf(InvalidCursorError);
        });

        test.each([
            ["signed", CursorProtection.Signed],
            ["encrypted", CursorProtection.Encrypted],
        ])("a %s token minted before a key rotation still reads under a manager carrying the old key", async (_label, protection) => {
            const beforeRotation = protectedCodec({ appKey: PREVIOUS_KEY });
            const afterRotation = protectedCodec({ appKey: CURRENT_KEY, previousKeys: [PREVIOUS_KEY] });
            const token = await beforeRotation.encode(
                { cells: [7], direction: "after", inclusive: false },
                FINGERPRINT,
                protection
            );

            expect((await afterRotation.decode(token, FINGERPRINT, protection)).cells).toEqual([7]);
        });

        test.each([
            ["signed", CursorProtection.Signed],
            ["encrypted", CursorProtection.Encrypted],
        ])("a %s token minted under a key the reader has never held is refused", async (_label, protection) => {
            const strangerCodec = protectedCodec({ appKey: PREVIOUS_KEY });
            const token = await strangerCodec.encode(
                { cells: [7], direction: "after", inclusive: false },
                FINGERPRINT,
                protection
            );
            const newKeyOnly = protectedCodec({ appKey: CURRENT_KEY });

            expect(await captureRejection(() => newKeyOnly.decode(token, FINGERPRINT, protection)))
                .toBeInstanceOf(InvalidCursorError);
        });
    });

    describe("resolving the lockbox", () => {
        test("the plain mode never touches the container — a plain cursor works with no Encryption module wired at all", async () => {
            const codec = new CursorCodec(createTestServiceContainer(), CursorProtection.Plain);
            const token = await codec.encode({ cells: [7], direction: "after", inclusive: false }, FINGERPRINT, CursorProtection.Plain);

            expect((await codec.decode(token, FINGERPRINT, CursorProtection.Plain)).cells).toEqual([7]);
        });

        test("a protected mode without the Encryption module fails LOUD — a wiring problem never masquerades as a bad cursor", async () => {
            const codec = new CursorCodec(createTestServiceContainer(), CursorProtection.Encrypted);
            const rejection = await captureRejection(
                () => codec.encode({ cells: [7], direction: "after", inclusive: false }, FINGERPRINT, CursorProtection.Encrypted)
            );

            expect(rejection).toBeInstanceOf(Error);
            expect(rejection).not.toBeInstanceOf(InvalidCursorError);
        });

        test("a failed resolution is not memoised — a container that gains the module afterwards is not stuck on the first miss", async () => {
            const container = createTestServiceContainer();
            const codec = new CursorCodec(container, CursorProtection.Encrypted);

            await captureRejection(
                () => codec.encode({ cells: [7], direction: "after", inclusive: false }, FINGERPRINT, CursorProtection.Encrypted)
            );

            withEncryption(container);

            const token = await codec.encode({ cells: [7], direction: "after", inclusive: false }, FINGERPRINT, CursorProtection.Encrypted);

            expect((await codec.decode(token, FINGERPRINT, CursorProtection.Encrypted)).cells).toEqual([7]);
        });

        test("an unknown protection is a build error, not a cursor error — nobody minted a token to be wrong about", async () => {
            const codec = protectedCodec();
            const rejection = await captureRejection(
                () => codec.encode({ cells: [7], direction: "after", inclusive: false }, FINGERPRINT, "sealed" as CursorProtection)
            );

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("unknown cursor protection 'sealed'");
        });
    });
});
