import { describe, expect, test } from "bun:test";

import { alias, bigint, idPrimaryKey, integer, table, TableRepository, text, uuid, uuidPrimaryKey } from "@voltis/modules/Database/main";
import type { InferRow, MutableRow, NewRow, RepositoryKey, TableReference } from "@voltis/modules/Database/main";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * How a table repository's rows are typed. A loaded row is the table's
 * row with every column writable (`MutableRow`), where the query
 * builder's row stays readonly. `make()` takes the table's insert shape
 * and nothing else, and its row (`NewRow`) holds the values given, plus
 * the uuid key it fills in, with every other column the database fills
 * absent until `persisted()` hands the row back typed in full. A finder
 * takes the key column's cell, or an object of the key's cells
 * (`RepositoryKey`), which `voltis/database` exports so a repository's
 * `notFoundError()` override can name its key.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

const orders = table("orders", { id: idPrimaryKey(), reference: text(), status: text().default("draft"), note: text().nullable() });
const members = table("members", { id: uuidPrimaryKey(), email: text() });
const tokens = table("tokens", { id: uuid().primaryKey(), label: text() });
const ledgers = table("ledgers", { id: bigint().primaryKey(), label: text() });
const seats = table("seats", { venueId: integer().primaryKey(), seatNumber: integer().primaryKey(), label: text() });
const memberships = table(
    "memberships",
    { teamId: integer(), userId: integer(), role: text() },
    { primaryKey: ["teamId", "userId"] }
);
const codes = table("codes", { code: integer(), label: text() }, { primaryKey: ["code"] });
const codeAlias = alias(codes, "code_alias");
type UnmarkedCodes = TableReference<"codes", typeof codes.$definitions>;

class OrderRepository extends TableRepository<typeof orders>
{
    protected readonly table = orders;
}

class MemberRepository extends TableRepository<typeof members>
{
    protected readonly table = members;
}

class TokenRepository extends TableRepository<typeof tokens>
{
    protected readonly table = tokens;
}

class SeatMissingError extends Error
{
    public constructor()
    {
        super("No such seat.");
        this.name = "SeatMissingError";
    }
}

/** A repository overriding notFoundError(), naming its composite key with the type the barrel exports. */
class SeatRepository extends TableRepository<typeof seats>
{
    protected readonly table = seats;

    protected override notFoundError(key: RepositoryKey<typeof seats>, _statementText: string): Error
    {
        type _Pins = [
            Expect<Equal<typeof key, { readonly venueId: number; readonly seatNumber: number }>>,
        ];

        const pinned: _Pins | null = null;

        void pinned;

        return new SeatMissingError();
    }
}

function aLoadedRowIsWritableAndTheBuildersIsNot(): void
{
    type _Pins = [
        Expect<Equal<MutableRow<typeof orders>, { id: number; reference: string; status: string; note: string | null }>>,
        Expect<Equal<InferRow<typeof orders>, { readonly id: number; readonly reference: string; readonly status: string; readonly note: string | null }>>,
        Expect<Equal<Awaited<ReturnType<OrderRepository["find"]>>, MutableRow<typeof orders> | null>>,
        Expect<Equal<Awaited<ReturnType<OrderRepository["findOrFail"]>>, MutableRow<typeof orders>>>,
        Expect<Equal<Awaited<ReturnType<OrderRepository["findMany"]>>, readonly MutableRow<typeof orders>[]>>,
        Expect<Equal<Awaited<ReturnType<OrderRepository["all"]>>, readonly MutableRow<typeof orders>[]>>,
        Expect<Equal<ReturnType<OrderRepository["persisted"]>, MutableRow<typeof orders>>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function aNewRowHoldsTheValuesGivenAndTheUuidKeyMakeFills(orderRows: OrderRepository, memberRows: MemberRepository): void
{
    const order = orderRows.make({ reference: "R-1" });
    const member = memberRows.make({ email: "member@example.test" });
    const memberWithKey = memberRows.make({ id: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11", email: "member@example.test" });

    type _Pins = [
        // The identity key, the defaulted status and the nullable note are
        // absent: the database fills them, so they are not known yet.
        Expect<Equal<keyof typeof order, "reference">>,
        Expect<Equal<typeof order, NewRow<typeof orders, { reference: string }>>>,
        Expect<Equal<typeof member["id"], string>>,
        Expect<Equal<keyof typeof member, "id" | "email">>,
        Expect<Equal<typeof memberWithKey["id"], string>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;

    // A new row is writable, as a loaded one is.
    order.reference = "R-2";
}

function makeTakesTheInsertShapeAndNothingElse(orderRows: OrderRepository, tokenRows: TokenRepository): void
{
    // @ts-expect-error — the identity key is generated always, so no insert gives one
    void orderRows.make({ id: 1, reference: "R-1" });

    // @ts-expect-error — a property the table does not declare
    void orderRows.make({ reference: "R-1", colour: "red" });

    // @ts-expect-error — a required column left out
    void orderRows.make({ status: "draft" });

    // @ts-expect-error — a uuid key with no default must be given
    void tokenRows.make({ label: "no key" });

    // @ts-expect-error — a value of the wrong type
    void orderRows.make({ reference: 1 });
}

function persistedTakesARowTheRepositoryStages(orderRows: OrderRepository, loaded: MutableRow<typeof orders>): void
{
    const made = orderRows.make({ reference: "R-1" });

    type _Pins = [
        Expect<Equal<ReturnType<typeof orderRows.persisted>, MutableRow<typeof orders>>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
    void orderRows.persisted(made);
    void orderRows.persisted(loaded);

    // @ts-expect-error — a row of another table
    void orderRows.persisted({ email: "member@example.test" });
}

function aFinderTakesTheKeysCellOrAnObjectOfItsCells(): void
{
    type _Pins = [
        Expect<Equal<RepositoryKey<typeof orders>, number>>,
        Expect<Equal<RepositoryKey<typeof members>, string>>,
        // A plain bigint() is read as a string, so its key is one too.
        Expect<Equal<RepositoryKey<typeof ledgers>, string>>,
        // A key flagged on two columns is an object naming both.
        Expect<Equal<RepositoryKey<typeof seats>, { readonly venueId: number; readonly seatNumber: number }>>,
        // A key the table's primaryKey option names is typed as one
        // flagged on its columns: an object of every key cell, required.
        Expect<Equal<RepositoryKey<typeof memberships>, { readonly teamId: number; readonly userId: number }>>,
        // A one-column key the option names is the column's cell, as a flagged one is.
        Expect<Equal<RepositoryKey<typeof codes>, number>>,
        // An alias keeps the table's declared key.
        Expect<Equal<RepositoryKey<typeof codeAlias>, number>>,
        // A table type that lost its marks to an annotation, flagging no
        // column, cannot show its key: any of its cells, checked at the call.
        Expect<Equal<RepositoryKey<UnmarkedCodes>, { readonly code?: number; readonly label?: string }>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function aKeyFinderRefusesAnotherKind(orderRows: OrderRepository): void
{
    // @ts-expect-error — the key of an identity column is a number
    void orderRows.find("1");

    // @ts-expect-error — a one-column key is its cell, not an object
    void orderRows.find({ id: 1 });

    // @ts-expect-error — and findMany() takes the same keys
    void orderRows.findMany([null]);
}

describe("a table repository's row types", () => {
    test("the file loads", () => {
        expect(aLoadedRowIsWritableAndTheBuildersIsNot).toBeInstanceOf(Function);
        expect(aNewRowHoldsTheValuesGivenAndTheUuidKeyMakeFills).toBeInstanceOf(Function);
        expect(makeTakesTheInsertShapeAndNothingElse).toBeInstanceOf(Function);
        expect(persistedTakesARowTheRepositoryStages).toBeInstanceOf(Function);
        expect(aFinderTakesTheKeysCellOrAnObjectOfItsCells).toBeInstanceOf(Function);
        expect(aKeyFinderRefusesAnotherKind).toBeInstanceOf(Function);
        expect(SeatRepository).toBeInstanceOf(Function);
    });
});
