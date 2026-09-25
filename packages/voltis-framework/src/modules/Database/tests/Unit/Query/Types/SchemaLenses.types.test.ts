import { describe, expect, test } from "bun:test";

import { archive, articles, keyed, memberships, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import type { WritableKeys } from "@voltis/modules/Database/Schema/Types/WritableKeys";

/**
 * The schema lenses: what a declaration says a ROW looks like, what an
 * INSERT may supply, and what an UPDATE may change. These are the
 * types every userland query is written against, so getting the
 * optionality right is the whole point — a key that is optional when
 * it should be required is a runtime failure the compiler was meant to
 * catch.
 *
 * The teeth here are in `bun run typecheck`, not in Bun: the runtime
 * test at the bottom only proves the file loaded. Every `Equal<>` that
 * resolved to `false` would fail its `Expect<true>` constraint, and
 * every `@ts-expect-error` that stopped being an error fails as an
 * unused directive.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

// --- $row: what a read hands back ---

type ArchiveRow = typeof archive.$row;

type _RowShape = [
    Expect<Equal<ArchiveRow["id"], number>>,
    Expect<Equal<ArchiveRow["email"], string>>,
    Expect<Equal<ArchiveRow["createdAt"], Instant>>,

    // A nullable column widens the CELL, and only the cell.
    Expect<Equal<ArchiveRow["teamId"], number | null>>,

    // `oneOf` and an enum both narrow to their literal union.
    Expect<Equal<ArchiveRow["plan"], "free" | "pro">>,
];

type UsersRow = typeof users.$row;

type _RowTypeMap = [
    // The pinned type map: int8 and numeric arrive as exact strings.
    Expect<Equal<UsersRow["bigCount"], string>>,
    Expect<Equal<UsersRow["balance"], string>>,

    // A declared decode is what changes that, and only for its column.
    Expect<Equal<UsersRow["bigCountNumber"], number>>,

    // Temporal columns carry their own primitive, never a Date.
    Expect<Equal<UsersRow["updatedAt"], LocalDateTime | null>>,
    Expect<Equal<UsersRow["born"], LocalDate | null>>,

    // A jsonb column carries its DECLARED shape — the declaration is
    // the truth, since nothing validates the document on read.
    Expect<Equal<UsersRow["meta"], { age: number; tags: string[] }>>,

    // An encrypted column reads as its PLAINTEXT: the assembler
    // decrypts before the row is handed over.
    Expect<Equal<UsersRow["journal"], string | null>>,
];

// --- $insert: what a write may supply ---

type ArchiveInsert = typeof archive.$insert;

type _InsertOptionality = [
    // A serial key is optional — the database mints it.
    Expect<Equal<undefined extends ArchiveInsert["id"] ? true : false, true>>,

    // A column with a default is optional too.
    Expect<Equal<undefined extends ArchiveInsert["plan"] ? true : false, true>>,

    // A required column with no default is NOT.
    Expect<Equal<undefined extends ArchiveInsert["email"] ? true : false, false>>,
    Expect<Equal<undefined extends ArchiveInsert["createdAt"] ? true : false, false>>,
];

type KeyedInsert = typeof keyed.$insert;

type _UuidKeyOptionality = [
    // A uuid key WITH a default is optional, exactly as a serial is —
    // the server mints it through the declared expression.
    Expect<Equal<undefined extends KeyedInsert["id"] ? true : false, true>>,
    Expect<Equal<undefined extends KeyedInsert["label"] ? true : false, false>>,
];

type _CompositeKeyInsert = [
    // A composite key declared through the option has no default, so
    // both of its columns must be supplied.
    Expect<Equal<undefined extends typeof memberships.$insert["userId"] ? true : false, false>>,
    Expect<Equal<undefined extends typeof memberships.$insert["teamId"] ? true : false, false>>,
];

// --- $update: what a write may change ---

type ArchiveUpdate = typeof archive.$update;

type _UpdateOptionality = [
    // Every column is optional on an update — a partial write is the
    // normal case.
    Expect<Equal<undefined extends ArchiveUpdate["email"] ? true : false, true>>,
    Expect<Equal<undefined extends ArchiveUpdate["plan"] ? true : false, true>>,
];

// --- a primary key cannot be re-widened to nullable ---

type PrimaryKeyColumn = ReturnType<ReturnType<typeof serial>["primaryKey"]>;

type _PrimaryKeyStaysNotNull = [
    // nullable() after primaryKey() has nothing to chain on: its result type is never, and the call throws at declaration.
    Expect<Equal<ReturnType<PrimaryKeyColumn["nullable"]>, never>>,

    // Without primaryKey(), nullable() still hands back a declaration.
    Expect<Equal<[ReturnType<ReturnType<typeof integer>["nullable"]>] extends [never] ? true : false, false>>,
];

// --- undefined is never a VALUE, only an absence ---

type _UndefinedIsNotAValue = [
    // A nullable column's cell admits null, never undefined: absence
    // is expressed by omitting the key, which is a different thing.
    Expect<Equal<null extends ArchiveRow["teamId"] ? true : false, true>>,
    Expect<Equal<undefined extends ArchiveRow["teamId"] ? true : false, false>>,
];

// --- a generated column is read back, never written ---

type ArticlesRow = typeof articles.$row;
type ArticlesInsert = typeof articles.$insert;
type ArticlesUpdate = typeof articles.$update;

/**
 * Every column the database does not compute: the by-default identity,
 * the plain columns and the defaulted audit pair.
 */
type ArticlesWritableKeys = "legacyNumber" | "title" | "score" | "createdAt" | "updatedAt";

type _GeneratedRowShape = [
    // A read hands every column back: the identity key (an int8 read
    // as a number), the stored generation and the by-default identity.
    Expect<Equal<ArticlesRow["id"], number>>,
    Expect<Equal<ArticlesRow["slug"], string>>,
    Expect<Equal<ArticlesRow["legacyNumber"], number>>,
];

type _GeneratedKeysLeaveTheWriteShapes = [
    // A generated column has NO write key — not an optional one: the
    // key is absent from both shapes, so naming it is a type error.
    Expect<Equal<"id" extends keyof ArticlesInsert ? true : false, false>>,
    Expect<Equal<"slug" extends keyof ArticlesInsert ? true : false, false>>,
    Expect<Equal<"id" extends keyof ArticlesUpdate ? true : false, false>>,
    Expect<Equal<"slug" extends keyof ArticlesUpdate ? true : false, false>>,

    // A by-default identity is a defaulted key: optional on insert,
    // present on update.
    Expect<Equal<undefined extends ArticlesInsert["legacyNumber"] ? true : false, true>>,
    Expect<Equal<"legacyNumber" extends keyof ArticlesUpdate ? true : false, true>>,

    // A plain required column stays required.
    Expect<Equal<undefined extends ArticlesInsert["title"] ? true : false, false>>,

    // The update keys and the lens agree on exactly the writable set.
    Expect<Equal<keyof ArticlesUpdate, ArticlesWritableKeys>>,
    Expect<Equal<WritableKeys<typeof articles.$definitions>, ArticlesWritableKeys>>,

    // The audit pair spreads in as optional Instants.
    Expect<Equal<undefined extends ArticlesInsert["createdAt"] ? true : false, true>>,
    Expect<Equal<undefined extends ArticlesInsert["updatedAt"] ? true : false, true>>,
    Expect<Equal<Exclude<ArticlesInsert["createdAt"], undefined>, Instant>>,
    Expect<Equal<Exclude<ArticlesInsert["updatedAt"], undefined>, Instant>>,
];

// --- negatives: shapes the lenses must refuse ---

/** Never called: declared so the compiler checks each directive below is still an error. */
function insertNegatives(): void
{
    // @ts-expect-error — `email` is required: it has no default.
    const missingRequired: typeof archive.$insert = { createdAt: null as never };

    // @ts-expect-error — a column the table does not declare.
    const unknownColumn: typeof archive.$insert = { email: "a", createdAt: null as never, nope: 1 };

    // @ts-expect-error — `plan` is a literal union, not any string.
    const wrongLiteral: typeof archive.$insert = { email: "a", createdAt: null as never, plan: "gold" };

    // @ts-expect-error — undefined is not a value for a nullable column.
    const undefinedCell: typeof archive.$row = { id: 1, email: "a", plan: "free", createdAt: null as never, teamId: undefined };

    void missingRequired;
    void unknownColumn;
    void wrongLiteral;
    void undefinedCell;
}

/**
 * Never called: the generated keys are absent from the lenses, so a
 * literal naming one is refused at the shape.
 */
function generatedKeyNegatives(): void
{
    // @ts-expect-error — a generated column has no write key: the identity key is not in $insert.
    const generatedInsertKey: typeof articles.$insert = { title: "t", id: 1 };

    // @ts-expect-error — a generated column has no write key: the stored generation is not in $update.
    const generatedUpdateKey: typeof articles.$update = { slug: "x" };

    void generatedInsertKey;
    void generatedUpdateKey;
}

describe("the schema lenses", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded
        // and consumes each matrix so `noUnusedLocals` keeps them
        // honest. `bun run typecheck` is what enforces the pins.
        const rowShape: _RowShape = [true, true, true, true, true];
        const rowTypeMap: _RowTypeMap = [true, true, true, true, true, true, true];
        const insertOptionality: _InsertOptionality = [true, true, true, true];
        const uuidKeyOptionality: _UuidKeyOptionality = [true, true];
        const compositeKeyInsert: _CompositeKeyInsert = [true, true];
        const updateOptionality: _UpdateOptionality = [true, true];
        const primaryKeyStaysNotNull: _PrimaryKeyStaysNotNull = [true, true];
        const undefinedIsNotAValue: _UndefinedIsNotAValue = [true, true];

        expect([
            rowShape, rowTypeMap, insertOptionality, uuidKeyOptionality,
            compositeKeyInsert, updateOptionality, primaryKeyStaysNotNull, undefinedIsNotAValue,
        ].flat()).not.toContain(false);
        expect(typeof insertNegatives).toBe("function");

        const generatedRowShape: _GeneratedRowShape = [true, true, true];
        const generatedKeysLeaveTheWriteShapes: _GeneratedKeysLeaveTheWriteShapes = [
            true, true, true, true, true, true, true, true, true, true, true, true, true,
        ];

        expect([generatedRowShape, generatedKeysLeaveTheWriteShapes].flat()).not.toContain(false);
        expect(typeof generatedKeyNegatives).toBe("function");
    });
});
