import { describe, expect, test } from "bun:test";

import { alias, bigint, bytea, copyOf, idPrimaryKey, integer, table, TableRepository, text, uuid, uuidPrimaryKey } from "@voltis/modules/Database/main";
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
 * `notFoundError()` override can name its key. A bytes cell is read as a
 * copy, so a row types it read-only: an edit made in place would change
 * only the copy, and the cell changes by assignment.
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
const files = table("files", { id: idPrimaryKey(), name: text(), payload: bytea(), thumbnail: bytea().nullable(), chunks: bytea().array() });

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

class FileRepository extends TableRepository<typeof files>
{
    protected readonly table = files;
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

function aBytesCellIsReadOnlySinceEachReadIsACopy(fileRows: FileRepository, loaded: MutableRow<typeof files>): void
{
    const made = fileRows.make({ name: "a.bin", payload: new Uint8Array([1]), chunks: [] });
    const copied = copyOf(loaded);

    type _Pins = [
        Expect<Equal<MutableRow<typeof files>["payload"], Readonly<Uint8Array>>>,
        Expect<Equal<MutableRow<typeof files>["thumbnail"], Readonly<Uint8Array> | null>>,
        Expect<Equal<MutableRow<typeof files>["chunks"], readonly Readonly<Uint8Array>[]>>,
        Expect<Equal<typeof made["payload"], Readonly<Uint8Array>>>,
        // The builder's rows hold the arrays themselves, so they keep the declared type.
        Expect<Equal<InferRow<typeof files>["payload"], Uint8Array>>,
        // copyOf() hands back the type it was given.
        Expect<Equal<typeof copied, MutableRow<typeof files>>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;

    // @ts-expect-error — an edit made in place would change only the copy the read handed out
    loaded.payload[0] = 1;

    // @ts-expect-error — so would one through an element of an array of bytes
    loaded.chunks[0]![0] = 1;

    // @ts-expect-error — a make() row's bytes are read as copies too
    made.payload[0] = 2;

    // A new array assigned is how the cell changes.
    loaded.payload = loaded.payload.with(0, 1);
    loaded.thumbnail = null;
    made.payload = new Uint8Array([2]);

    // And the cell still goes to anything that takes bytes.
    const lengthOf = (bytes: Uint8Array): number => bytes.length;

    void lengthOf(loaded.payload);
    void new TextDecoder().decode(loaded.payload);
}

describe("a table repository's row types", () => {
    test("the file loads", () => {
        expect(aLoadedRowIsWritableAndTheBuildersIsNot).toBeInstanceOf(Function);
        expect(aNewRowHoldsTheValuesGivenAndTheUuidKeyMakeFills).toBeInstanceOf(Function);
        expect(makeTakesTheInsertShapeAndNothingElse).toBeInstanceOf(Function);
        expect(persistedTakesARowTheRepositoryStages).toBeInstanceOf(Function);
        expect(aFinderTakesTheKeysCellOrAnObjectOfItsCells).toBeInstanceOf(Function);
        expect(aKeyFinderRefusesAnotherKind).toBeInstanceOf(Function);
        expect(aBytesCellIsReadOnlySinceEachReadIsACopy).toBeInstanceOf(Function);
        expect(SeatRepository).toBeInstanceOf(Function);
    });
});
