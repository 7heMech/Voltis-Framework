import { describe, expect, test } from "bun:test";

import { CursorCodec } from "@voltis/modules/Database/Query/Execution/CursorCodec";
import { CursorProtection } from "@voltis/modules/Database/Types/CursorProtection";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { InvalidCursorError } from "@voltis/modules/Database/Errors/InvalidCursorError";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * A cursor carries a temporal boundary as the server's own text — the
 * string cell — never as a datetime primitive: the primitives hold
 * milliseconds, the column holds microseconds, and a boundary that
 * travelled as one would repeat or skip the rows sharing its
 * millisecond. These cases pin the codec's side of that contract:
 * the refusal of a primitive, the string round-trip, and the rejection
 * of the temporal cell tags that once existed.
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
});
