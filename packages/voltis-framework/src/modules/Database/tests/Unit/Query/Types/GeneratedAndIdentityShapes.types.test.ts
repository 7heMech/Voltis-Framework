import { describe, expect, test } from "bun:test";

import { IdentityGeneration } from "#voltis/modules/Database/Types/IdentityGeneration";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { teams, users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";
import { uuidPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import type { BigintColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";
import type { GeneratedExpression } from "#voltis/modules/Database/Schema/Types/GeneratedExpression";
import type { IdentityColumnOptions } from "#voltis/modules/Database/Schema/Types/IdentityColumnOptions";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Override } from "#voltis/modules/Database/Schema/Types/Override";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { SoftDeleteColumns } from "#voltis/modules/Database/Schema/Types/SoftDeleteColumns";
import type { TextColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { TimestampColumns } from "#voltis/modules/Database/Schema/Types/TimestampColumns";

/**
 * The phantom states of the generated and identity declarations, and
 * of the convenience helpers built from them. `generated: true` is the
 * flag `WritableKeys` reads to drop a key from the insert and update
 * shapes, so which chain sets it — and which does NOT (`by default`
 * is a defaulted key, not a generated one) — is what these pins hold.
 *
 * The expected states are written out in full, `readonly` fields
 * included, because `Fresh` and `Override` declare them so and `Equal`
 * tells a mutable field from a readonly one; the helpers' states are
 * pinned as their signatures declare them.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

// --- identity(): generated always, or a defaulted key ---

const identityBare = integer().identity();
const identityAlways = integer().identity({ generation: "always" });
const identityByDefault = integer().identity({ generation: "by default" });
const identityByDefaultMember = integer().identity({ generation: IdentityGeneration.ByDefault });

type IdentityAlwaysState = {
    readonly type: number;
    readonly nullable: false;
    readonly hasDefault: false;
    readonly primary: false;
    readonly generated: true;
};

type IdentityByDefaultState = {
    readonly type: number;
    readonly nullable: false;
    readonly hasDefault: true;
    readonly primary: false;
    readonly generated: false;
};

type _IdentityStates = [
    // A bare identity() is generated always: not-null, no default,
    // and no write key.
    Expect<Equal<typeof identityBare, NumericColumnDefinition<IdentityAlwaysState, "int4">>>,
    Expect<Equal<typeof identityAlways, NumericColumnDefinition<IdentityAlwaysState, "int4">>>,

    // By default is a DEFAULTED key, like serial(): the sequence fills
    // it when omitted, a supplied value wins, and the key stays.
    Expect<Equal<typeof identityByDefault, NumericColumnDefinition<IdentityByDefaultState, "int4">>>,

    // The as-const member is the same literal, so it reaches the same
    // overload as the string.
    Expect<Equal<typeof identityByDefaultMember, NumericColumnDefinition<IdentityByDefaultState, "int4">>>,
];

/** Never called: `serial().identity()` throws at declaration, so its type is read without running it. */
function identityOnSerial()
{
    return serial().identity();
}

/** Never called: `numeric().identity()` throws at declaration too. */
function identityOnNumeric()
{
    return numeric().identity();
}

type _IdentityIsTheIntegerTypesOnly = [
    Expect<Equal<ReturnType<typeof identityOnSerial>, never>>,
    Expect<Equal<ReturnType<typeof identityOnNumeric>, never>>,
];

// --- generatedAs(): generated, nullability kept ---

const generatedText = text().generatedAs(() => users.email.lower());
const generatedNullableText = text().nullable().generatedAs(() => users.email.lower());

type _GeneratedAsStates = [
    Expect<Equal<typeof generatedText, TextColumnDefinition<{
        readonly type: string;
        readonly nullable: false;
        readonly hasDefault: false;
        readonly primary: false;
        readonly generated: true;
    }, "text">>>,

    // A generated column may be nullable — the expression decides —
    // and generatedAs() keeps the flag it found.
    Expect<Equal<typeof generatedNullableText, TextColumnDefinition<{
        readonly type: string;
        readonly nullable: true;
        readonly hasDefault: false;
        readonly primary: false;
        readonly generated: true;
    }, "text">>>,
];

// --- the self-referencing thunk needs its return annotation ---

/**
 * The thunk names the table's own column, so its return is annotated:
 * the compiler then checks the body once the table's type exists
 * instead of needing it to infer the thunk.
 */
const events = table("events", {
    title: text(),
    slug: text().generatedAs((): GeneratedExpression<string> => events.title.lower()),
});

/** A thunk over ANOTHER table needs no annotation — that table's type is complete. */
const summaries = table("summaries", {
    id: serial().primaryKey(),
    teamLabel: text().generatedAs(() => teams.name.lower()),
});

type _AnnotatedSelfReferenceKeepsTheRowType = [
    // No collapse to `any`: the generated column reads as its cell type.
    Expect<Equal<typeof events.$row["slug"], string>>,
    Expect<Equal<typeof events.$row["title"], string>>,
    Expect<Equal<typeof summaries.$row["teamLabel"], string>>,

    // And the generated key is absent from the write shapes.
    Expect<Equal<"slug" extends keyof typeof events.$insert ? true : false, false>>,
    Expect<Equal<"teamLabel" extends keyof typeof summaries.$update ? true : false, false>>,
];

/** Never called: declared so the compiler checks the un-annotated self-reference is still refused. */
function unannotatedSelfReference(): void
{
    // Without the annotation the thunk's return type needs the table's
    // own type, which is still being computed: the compiler reports
    // the circularity on the declaration (TS7022) and on the thunk
    // (TS7024), so the directive sits on each line it names.

    // @ts-expect-error — the thunk's return needs the table's own type, so the declaration is implicitly any (TS7022).
    const circular = table("circular", {
        title: text(),
        // @ts-expect-error — the thunk cannot infer its return from a body that names the table being declared (TS7024).
        slug: text().generatedAs(() => circular.title.lower()),
    });

    void circular;
}

// --- the helpers' declared states ---

const foreignTeam = foreignId(() => teams.id);
const optionalForeignTeam = foreignId(() => teams.id).nullable();

type _HelperStates = [
    Expect<Equal<ReturnType<typeof idPrimaryKey>, BigintColumnDefinition<{
        type: number;
        nullable: false;
        hasDefault: false;
        primary: true;
        generated: true;
    }, "int8">>>,
    Expect<Equal<ReturnType<typeof uuidPrimaryKey>, TextColumnDefinition<{
        type: string;
        nullable: false;
        hasDefault: true;
        primary: true;
        generated: false;
    }, "uuid">>>,
    Expect<Equal<typeof foreignTeam, BigintColumnDefinition<Override<Fresh<string>, { type: number }>, "int8">>>,

    // nullable() after foreignId() keeps the int8 class, so the decode
    // it declared is not lost with the class.
    Expect<Equal<typeof optionalForeignTeam, BigintColumnDefinition<{
        readonly type: number;
        readonly nullable: true;
        readonly hasDefault: false;
        readonly primary: false;
        readonly generated: false;
    }, "int8">>>,

    Expect<Equal<ReturnType<typeof timestamps>, TimestampColumns>>,
    Expect<Equal<ReturnType<typeof softDeletes>, SoftDeleteColumns>>,
];

// --- the helpers through table(): what an insert sees ---

const conventional = table("conventional", {
    id: idPrimaryKey(),
    teamId: foreignId(() => teams.id),
    ownerId: foreignId(() => users.id).nullable(),
    ...softDeletes(),
});

const uuidKeyed = table("uuid_keyed", {
    id: uuidPrimaryKey(),
    label: text(),
});

type ConventionalInsert = typeof conventional.$insert;
type UuidKeyedInsert = typeof uuidKeyed.$insert;

type _HelpersThroughTable = [
    // An idPrimaryKey has NO insert key — not optional, absent.
    Expect<Equal<"id" extends keyof ConventionalInsert ? true : false, false>>,

    // A uuidPrimaryKey is optional: the server mints it when omitted.
    Expect<Equal<undefined extends UuidKeyedInsert["id"] ? true : false, true>>,
    Expect<Equal<Exclude<UuidKeyedInsert["id"], undefined>, string>>,

    // A foreignId is a required number; nullable() makes it optional
    // and widens the cell.
    Expect<Equal<undefined extends ConventionalInsert["teamId"] ? true : false, false>>,
    Expect<Equal<ConventionalInsert["teamId"], number>>,
    Expect<Equal<undefined extends ConventionalInsert["ownerId"] ? true : false, true>>,
    Expect<Equal<Exclude<ConventionalInsert["ownerId"], undefined>, number | null>>,

    // softDeletes() contributes an optional nullable Instant.
    Expect<Equal<undefined extends ConventionalInsert["deletedAt"] ? true : false, true>>,
    Expect<Equal<Exclude<ConventionalInsert["deletedAt"], undefined>, Instant | null>>,
];

// --- a foreign key to the table's own key needs the annotation too ---

/**
 * A tree's parent key references the table being declared, so its
 * thunk's return is annotated with `ReferencedColumn`, as a generation
 * expression over the table's own columns is with `GeneratedExpression`.
 */
const categories = table("categories", {
    id: idPrimaryKey(),
    name: text(),
    parentId: foreignId((): ReferencedColumn => categories.id).nullable(),
});

type CategoryInsert = typeof categories.$insert;

type _AnnotatedSelfReferencingKeyKeepsTheRowType = [
    // No collapse to `any`: the parent key reads as the key's own type.
    Expect<Equal<typeof categories.$row["parentId"], number | null>>,
    Expect<Equal<typeof categories.$row["id"], number>>,

    // A root category has no parent, so the key is optional on insert.
    Expect<Equal<undefined extends CategoryInsert["parentId"] ? true : false, true>>,
    Expect<Equal<Exclude<CategoryInsert["parentId"], undefined>, number | null>>,
];

/** Never called: declared so the compiler checks the un-annotated self-referencing key is still refused. */
function unannotatedSelfReferencingKey(): void
{
    // The same circularity as a generation expression's: the directive
    // sits on the declaration (TS7022) and on the thunk (TS7024).

    // @ts-expect-error — the thunk's return needs the table's own type, so the declaration is implicitly any (TS7022).
    const circularTree = table("circular_tree", {
        id: idPrimaryKey(),
        // @ts-expect-error — the thunk cannot infer its return from a body that names the table being declared (TS7024).
        parentId: foreignId(() => circularTree.id).nullable(),
    });

    void circularTree;
}

// --- negatives ---

/** Never called: declared so the compiler checks each directive below is still an error. */
function identityNegatives(): void
{
    const widenedOptions: IdentityColumnOptions = { generation: "by default" };

    // @ts-expect-error — no overload takes the widened options; only a literal reaches the optional-key shape.
    integer().identity(widenedOptions);

    // @ts-expect-error — identity() is the numeric family's: a text declaration has none.
    text().identity();
}

/** Never called: the generation expression must be of the column's cell type. */
function generatedAsNegatives(): void
{
    // @ts-expect-error — the expression's cell type must be the column's: a numeric expression on a text column.
    text().generatedAs(() => users.loginCount.plus(1));
}

describe("the generated and identity shapes", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded
        // and consumes each matrix so `noUnusedLocals` keeps them
        // honest. `bun run typecheck` is what enforces the pins.
        const identityStates: _IdentityStates = [true, true, true, true];
        const identityIsTheIntegerTypesOnly: _IdentityIsTheIntegerTypesOnly = [true, true];
        const generatedAsStates: _GeneratedAsStates = [true, true];
        const annotatedSelfReferenceKeepsTheRowType: _AnnotatedSelfReferenceKeepsTheRowType = [true, true, true, true, true];
        const helperStates: _HelperStates = [true, true, true, true, true, true];
        const helpersThroughTable: _HelpersThroughTable = [true, true, true, true, true, true, true, true, true];
        const annotatedSelfReferencingKeyKeepsTheRowType: _AnnotatedSelfReferencingKeyKeepsTheRowType = [true, true, true, true];

        expect([
            identityStates, identityIsTheIntegerTypesOnly, generatedAsStates, annotatedSelfReferenceKeepsTheRowType,
            helperStates, helpersThroughTable, annotatedSelfReferencingKeyKeepsTheRowType,
        ].flat()).not.toContain(false);
        expect(typeof identityOnSerial).toBe("function");
        expect(typeof identityOnNumeric).toBe("function");
        expect(typeof unannotatedSelfReference).toBe("function");
        expect(typeof unannotatedSelfReferencingKey).toBe("function");
        expect(typeof identityNegatives).toBe("function");
        expect(typeof generatedAsNegatives).toBe("function");
    });
});
