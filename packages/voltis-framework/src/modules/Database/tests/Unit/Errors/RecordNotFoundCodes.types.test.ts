import { describe, expect, test } from "bun:test";

import { EntityNotFoundError, RecordNotFoundError } from "@voltis/modules/Database/main";
import type { DatabaseRecordNotFoundCode } from "@voltis/modules/Database/main";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * The codes a `RecordNotFoundError` can carry. `EntityNotFoundError`
 * is a `RecordNotFoundError`, so the base declares its `code` as the
 * union of both codes, and the subclass narrows it to its own: a
 * handler mapping `RecordNotFoundError` covers repository lookups, and
 * a caller typed against the codes still narrows them with `===` or a
 * `switch` whose every case is checked.
 *
 * The teeth are in `bun run typecheck`; the runtime cases pin the codes
 * each class carries.
 */

function theCodesAreTheUnionAndEachClassNarrowsIt(): void
{
    type _Pins = [
        Expect<Equal<DatabaseRecordNotFoundCode, "database-record-not-found" | "database-entity-not-found">>,
        Expect<Equal<RecordNotFoundError["code"], DatabaseRecordNotFoundCode>>,
        Expect<Equal<EntityNotFoundError["code"], "database-entity-not-found">>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

/** How a caller typed against the codes describes a record that was not found. */
function describeNotFound(notFound: RecordNotFoundError): string
{
    switch (notFound.code)
    {
        case "database-record-not-found":
            return "a query matched no row";
        case "database-entity-not-found":
            return "a repository lookup matched no row";
        default:
        {
            // Every code is handled above, so nothing reaches here.
            const unhandled: never = notFound.code;

            return unhandled;
        }
    }
}

function anEntityCodeIsNarrowedByEquality(notFound: RecordNotFoundError): void
{
    if (notFound.code === "database-entity-not-found")
    {
        type _Pins = [
            Expect<Equal<typeof notFound.code, "database-entity-not-found">>,
        ];

        const pinned: _Pins | null = null;

        void pinned;
    }

    // @ts-expect-error — a code outside the union never matches
    void (notFound.code === "database-not-found");
}

describe("RecordNotFoundError's codes", () => {
    test("each class carries its own code, and an EntityNotFoundError is a RecordNotFoundError described by its own", () => {
        const recordNotFound = new RecordNotFoundError('select "users"."id" from "users" limit $1');
        const entityNotFound = new EntityNotFoundError("users", 'select "users"."id" from "users" where "users"."id" = $1 limit $2');

        expect(recordNotFound.code).toBe("database-record-not-found");
        expect(entityNotFound.code).toBe("database-entity-not-found");
        expect(entityNotFound).toBeInstanceOf(RecordNotFoundError);
        expect([describeNotFound(recordNotFound), describeNotFound(entityNotFound)]).toEqual([
            "a query matched no row",
            "a repository lookup matched no row",
        ]);
    });

    test("the file's type pins load", () => {
        expect(theCodesAreTheUnionAndEachClassNarrowsIt).toBeInstanceOf(Function);
        expect(anEntityCodeIsNarrowedByEquality).toBeInstanceOf(Function);
    });
});
