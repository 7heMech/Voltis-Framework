import { describe, expect, test } from "bun:test";

import { alias, bigint, boolean, bytea, copyOf, idPrimaryKey, integer, json, jsonb, serial, table, TableRepository, text, timestamptz, uuid, uuidPrimaryKey, uuidv7 } from "@voltis/modules/Database/main";
import type { InferRow, MutableRow, NewRow, RepositoryKey, TableReference } from "@voltis/modules/Database/main";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { Equal, Expect } from "@voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * How a table repository's rows are typed. A loaded row is the table's
 * row with every column writable (`MutableRow`), where the query
 * builder's row stays readonly. `make()` takes the table's insert shape
 * and nothing else, and its row (`NewRow`) holds the values given, plus
 * the key it fills in — a key of one uuid column with a default,
 * flagged with `.primaryKey()` or named by the table's `primaryKey`
 * option, never a key of several columns — with every other column the
 * database fills absent until `persisted()` hands the row back typed in
 * full. A finder takes the key column's cell, or an object of the key's
 * cells (`RepositoryKey`), which `voltis/database` exports so a
 * repository's `notFoundError()` override can name its key; a table
 * type that lost its marks to a hand-written annotation, and flags no
 * column, shows neither, so its finders take either form: a string,
 * number or bigint cell of one of its columns, or an object of its
 * cells. That type shows no key `make()` fills either. A bytes
 * cell is read as a copy, so a row types it read-only: an edit made in
 * place would change only the copy, and the cell changes by assignment.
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
// The nullable note puts a null in the row's type, which no key can be.
const codes = table("codes", { code: integer(), label: text(), note: text().nullable() }, { primaryKey: ["code"] });
const codeAlias = alias(codes, "code_alias");

// The same tables through a hand-written annotation, which carries no
// marks: a key the primaryKey option names is no longer shown, while a
// key flagged on its columns keeps its flags.
type UnmarkedCodes = TableReference<"codes", typeof codes.$definitions>;
type UnmarkedMemberships = TableReference<"memberships", typeof memberships.$definitions>;
const unmarkedCodes: UnmarkedCodes = codes;
const unmarkedMemberships: UnmarkedMemberships = memberships;

// A key the option names beside a column of every other kind, through
// the annotation: a bigint, a boolean, bytes, an array, a timestamp, and
// two documents whose type is open — an untyped json() one, typed
// unknown, and one typed with JSON.parse()'s result, which is any.
const samples = table(
    "samples",
    {
        code: integer(),
        label: text(),
        tally: bigint().asBigInt(),
        isActive: boolean(),
        payload: bytea(),
        tags: text().array(),
        stampedAt: timestamptz(),
        details: json(),
        parsed: jsonb<ReturnType<typeof JSON.parse>>(),
    },
    { primaryKey: ["code"] }
);
type UnmarkedSamples = TableReference<"samples", typeof samples.$definitions>;
const unmarkedSamples: UnmarkedSamples = samples;
const files = table("files", { id: idPrimaryKey(), name: text(), payload: bytea(), thumbnail: bytea().nullable(), chunks: bytea().array() });

// The keys make() fills, or leaves alone: a defaulted uuid key of one
// column, flagged or named by the primaryKey option; a composite key of
// defaulted uuid columns, either way; a defaulted key of another type,
// either way; a uuid key with no default; and a defaulted uuid column
// outside the key, either way.
const stickers = table("stickers", { id: uuid().default(uuidv7()).primaryKey(), label: text() });
const badges = table("badges", { id: uuid().default(uuidv7()), label: text() }, { primaryKey: ["id"] });
const badgeAlias = alias(badges, "badge_alias");
type UnmarkedBadges = TableReference<"badges", typeof badges.$definitions>;
const pairs = table("pairs", { left: uuid().default(uuidv7()).primaryKey(), right: uuid().default(uuidv7()).primaryKey(), label: text() });
const links = table(
    "links",
    { left: uuid().default(uuidv7()), right: uuid().default(uuidv7()), label: text() },
    { primaryKey: ["left", "right"] }
);
const tallies = table("tallies", { id: serial().primaryKey(), label: text() });
const counters = table("counters", { id: serial(), label: text() }, { primaryKey: ["id"] });
const passes = table("passes", { id: uuid(), label: text() }, { primaryKey: ["id"] });
const invites = table("invites", { id: uuidPrimaryKey(), token: uuid().default(uuidv7()), email: text() });
const tickets = table(
    "tickets",
    { id: uuid().default(uuidv7()), token: uuid().default(uuidv7()), label: text() },
    { primaryKey: ["id"] }
);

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

class StickerRepository extends TableRepository<typeof stickers>
{
    protected readonly table = stickers;
}

class BadgeRepository extends TableRepository<typeof badges>
{
    protected readonly table = badges;
}

class PairRepository extends TableRepository<typeof pairs>
{
    protected readonly table = pairs;
}

class LinkRepository extends TableRepository<typeof links>
{
    protected readonly table = links;
}

class TallyRepository extends TableRepository<typeof tallies>
{
    protected readonly table = tallies;
}

class InviteRepository extends TableRepository<typeof invites>
{
    protected readonly table = invites;
}

class UnmarkedCodeRepository extends TableRepository<typeof unmarkedCodes>
{
    protected readonly table = unmarkedCodes;
}

class UnmarkedMembershipRepository extends TableRepository<typeof unmarkedMemberships>
{
    protected readonly table = unmarkedMemberships;

    // Either form of key may arrive on a table type that shows no key, so
    // an override that reads a cell narrows the key to the object first.
    protected override notFoundError(key: RepositoryKey<typeof unmarkedMemberships>, _statementText: string): Error
    {
        // @ts-expect-error — a cell is read only once the key is narrowed, since a bare cell may arrive
        void key.teamId;

        return new Error(typeof key === "object" ? `No membership in team ${String(key.teamId)}.` : "No such membership.");
    }
}

class UnmarkedSampleRepository extends TableRepository<typeof unmarkedSamples>
{
    protected readonly table = unmarkedSamples;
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

function aOneColumnUuidKeyIsFilledWhetherFlaggedOrNamedByTheOption(stickerRows: StickerRepository, badgeRows: BadgeRepository): void
{
    const sticker = stickerRows.make({ label: "first" });
    const badge = badgeRows.make({ label: "first" });
    const badgeWithKey = badgeRows.make({ id: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11", label: "first" });

    type _Pins = [
        // A key flagged with .primaryKey() on its one uuid column, its
        // default written out rather than taken from uuidPrimaryKey().
        Expect<Equal<typeof sticker["id"], string>>,
        Expect<Equal<keyof typeof sticker, "id" | "label">>,
        // A key the primaryKey option names is filled the same way, so the
        // row holds it from make() on. Regression: the row's type read the
        // key from the columns' flags alone, so this key was filled but untyped.
        Expect<Equal<typeof badge["id"], string>>,
        Expect<Equal<keyof typeof badge, "id" | "label">>,
        Expect<Equal<typeof badgeWithKey["id"], string>>,
        // An alias keeps the table's declared key, so its new rows show it too.
        Expect<Equal<keyof NewRow<typeof badgeAlias, { label: string }>, "id" | "label">>,
        // A hand-written annotation drops the option's mark, so its type
        // shows no key, and the row's type leaves out the key make() still
        // fills from the declaration.
        Expect<Equal<keyof NewRow<UnmarkedBadges, { label: string }>, "label">>,
    ];

    const pinned: _Pins | null = null;

    void pinned;

    // The filled key reads without a cast, before any commit.
    const badgeKey: string = badge.id;

    void badgeKey;
}

function aKeyOfSeveralColumnsIsNeverFilled(pairRows: PairRepository, linkRows: LinkRepository): void
{
    const pair = pairRows.make({ label: "first" });
    const link = linkRows.make({ label: "first" });

    type _Pins = [
        // make() fills a key of one column only, so each defaulted uuid
        // column of a composite key stays absent until the commit inserts
        // the row and the database fills it. Regression: the type never
        // checked that the key had one column, so it typed each as filled.
        Expect<Equal<keyof typeof pair, "label">>,
        // The same holds for a composite key the primaryKey option names.
        Expect<Equal<keyof typeof link, "label">>,
        // A key column the values give is held as given, and the other is still not filled.
        Expect<Equal<keyof NewRow<typeof pairs, { left: string; label: string }>, "left" | "label">>,
    ];

    const pinned: _Pins | null = null;

    void pinned;

    // @ts-expect-error — a column of a composite key, which make() leaves to the database's default
    void pair.left;

    // @ts-expect-error — and a column of a composite key the primaryKey option names
    void link.right;
}

function aKeyIsFilledOnlyWhenItIsAUuidColumnWithADefault(tallyRows: TallyRepository, inviteRows: InviteRepository): void
{
    const tally = tallyRows.make({ label: "first" });
    const invite = inviteRows.make({ email: "invite@example.test" });

    type _Pins = [
        // A serial key has a default too, but the database assigns it on INSERT.
        Expect<Equal<keyof typeof tally, "label">>,
        // And the same for a serial key the option names.
        Expect<Equal<keyof NewRow<typeof counters, { label: string }>, "label">>,
        // A uuid key with no default is the caller's to give, here named by the option.
        Expect<Equal<keyof NewRow<typeof passes, { label: string }>, "label">>,
        // Only the key is filled: a defaulted uuid column outside it is the database's.
        Expect<Equal<keyof typeof invite, "id" | "email">>,
        // And the same beside a key the option names.
        Expect<Equal<keyof NewRow<typeof tickets, { label: string }>, "id" | "label">>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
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
        // column, shows neither its key's columns nor how many there are,
        // so it takes either form, checked at the call: a string, number
        // or bigint cell of one of its columns, never null, or an object
        // of any of its cells.
        // Regression: the fallback was the object alone, which a one-column
        // key refuses at the call, so no lookup both compiled and ran.
        Expect<Equal<RepositoryKey<UnmarkedCodes>, number | string | { readonly code?: number; readonly label?: string; readonly note?: string | null }>>,
        // A composite key the option names keeps its object form.
        Expect<Equal<RepositoryKey<UnmarkedMemberships>, number | string | { readonly teamId?: number; readonly userId?: number; readonly role?: string }>>,
        // A column of another kind adds no bare cell, and neither does a
        // document typed unknown or any, which would admit any value.
        // Regression: the bare cell was any column's cell, so a timestamp,
        // bytes, an array or, beside an untyped document, any value at
        // all compiled as a key.
        Expect<Equal<RepositoryKey<UnmarkedSamples>, number | string | bigint | {
            readonly code?: number;
            readonly label?: string;
            readonly tally?: bigint;
            readonly isActive?: boolean;
            readonly payload?: Uint8Array;
            readonly tags?: readonly string[];
            readonly stampedAt?: Instant;
            readonly details?: unknown;
            readonly parsed?: ReturnType<typeof JSON.parse>;
        }>>,
        // A key flagged on its columns keeps its flags through the
        // annotation, so the type still shows it, one column or several.
        Expect<Equal<RepositoryKey<TableReference<"orders", typeof orders.$definitions>>, number>>,
        Expect<Equal<RepositoryKey<TableReference<"seats", typeof seats.$definitions>>, { readonly venueId: number; readonly seatNumber: number }>>,
    ];

    const pinned: _Pins | null = null;

    void pinned;
}

function aTableTypeThatShowsNoKeyTakesEitherForm(
    codeRows: UnmarkedCodeRepository,
    membershipRows: UnmarkedMembershipRepository,
    sampleRows: UnmarkedSampleRepository,
    stampedAt: Instant
): void
{
    // A one-column key takes its bare cell, through every finder.
    void codeRows.find(1);
    void codeRows.findOrFail(1, { notFound: () => new Error("No such code.") });
    void codeRows.findMany([1, 2]);

    // A composite key keeps its object form, through every finder.
    void membershipRows.find({ teamId: 1, userId: 2 });
    void membershipRows.findOrFail({ teamId: 1, userId: 2 });
    void membershipRows.findMany([{ teamId: 1, userId: 2 }]);

    // A string, number or bigint cell of any column compiles, whatever
    // other columns the table has.
    void sampleRows.find(4);
    void sampleRows.find("four");
    void sampleRows.findMany([4n, 5]);

    // @ts-expect-error — null is no key, of one column or several, though a column may hold it
    void codeRows.find(null);

    // @ts-expect-error — nor a value no column of the table holds
    void codeRows.find(true);

    // @ts-expect-error — nor an object naming a column the table does not declare
    void membershipRows.find({ teamId: 1, seat: 2 });

    // @ts-expect-error — nor a boolean, though a column holds one
    void sampleRows.find(true);

    // @ts-expect-error — nor a timestamp
    void sampleRows.find(stampedAt);

    // @ts-expect-error — nor bytes
    void sampleRows.find(new Uint8Array([1]));

    // @ts-expect-error — nor an array
    void sampleRows.find(["a"]);

    // @ts-expect-error — nor an array among the keys findMany() takes
    void sampleRows.findMany([["a"], 4]);

    // @ts-expect-error — nor a column object, though a document column is open to any value
    void sampleRows.find(unmarkedSamples.code);

    // @ts-expect-error — nor an object naming a column the table does not declare, beside such a document
    void sampleRows.find({ undeclared: 1 });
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
        expect(aOneColumnUuidKeyIsFilledWhetherFlaggedOrNamedByTheOption).toBeInstanceOf(Function);
        expect(aKeyOfSeveralColumnsIsNeverFilled).toBeInstanceOf(Function);
        expect(aKeyIsFilledOnlyWhenItIsAUuidColumnWithADefault).toBeInstanceOf(Function);
        expect(makeTakesTheInsertShapeAndNothingElse).toBeInstanceOf(Function);
        expect(persistedTakesARowTheRepositoryStages).toBeInstanceOf(Function);
        expect(aFinderTakesTheKeysCellOrAnObjectOfItsCells).toBeInstanceOf(Function);
        expect(aTableTypeThatShowsNoKeyTakesEitherForm).toBeInstanceOf(Function);
        expect(aKeyFinderRefusesAnotherKind).toBeInstanceOf(Function);
        expect(aBytesCellIsReadOnlySinceEachReadIsACopy).toBeInstanceOf(Function);
        expect(SeatRepository).toBeInstanceOf(Function);
    });
});
