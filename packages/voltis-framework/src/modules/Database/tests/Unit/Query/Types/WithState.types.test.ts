import { describe, expect, test } from "bun:test";

import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "#voltis/modules/Database/Schema/Helpers/bigserial";
import { boolean } from "#voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "#voltis/modules/Database/Schema/Helpers/bytea";
import { citext } from "#voltis/modules/Database/Schema/Helpers/citext";
import { date } from "#voltis/modules/Database/Schema/Helpers/date";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { json } from "#voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { real } from "#voltis/modules/Database/Schema/Helpers/real";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { teams } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { time } from "#voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "#voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "#voltis/modules/Database/Schema/Helpers/tsvector";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { varchar } from "#voltis/modules/Database/Schema/Helpers/varchar";
import { vector } from "#voltis/modules/Database/Schema/Helpers/vector";
import type { ArrayColumnDefinition } from "#voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import type { BigintColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import type { BinaryColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BinaryColumnDefinition";
import type { BooleanColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BooleanColumnDefinition";
import type { ColumnDefinition } from "#voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { DecimalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/DecimalColumnDefinition";
import type { EncryptedColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import type { EnumColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { JsonColumnDefinition } from "#voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import type { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import type { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Override } from "#voltis/modules/Database/Schema/Types/Override";
import type { ScalarColumnDefinition } from "#voltis/modules/Database/Schema/ScalarColumnDefinition";
import type { TemporalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { TextColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { TsVectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import type { VectorColumnDefinition } from "#voltis/modules/Database/Schema/Columns/VectorColumnDefinition";

/**
 * `WithState`: a shared modifier (`nullable()`, `default()`,
 * `primaryKey()`) hands back the RECEIVER'S OWN FAMILY CLASS over the
 * new phantom state, so a family modifier may follow a shared one and
 * the fact modifiers (`unique()`, `index()`, `references()`,
 * `comment()`, `collate()`) rewrite no phantom at all. Every family
 * class is pinned once, because `WithState` classifies the receiver by
 * its `$family` / `$sqlType` literals through a table of its own — a
 * class missing from that table would silently fall back to the base
 * and lose its family modifiers after the first `nullable()`.
 *
 * The expected states are written out in full, `readonly` fields
 * included, because `Fresh` and `Override` declare them so and `Equal`
 * tells a mutable field from a readonly one. Two chain orders are each
 * pinned against that ONE written-out state rather than against each
 * other: the compiler relates two `Override` nestings by their alias
 * arguments, so `Equal` over the two inferred types reads `false` even
 * where every field agrees.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

/**
 * The state a fresh declaration reaches after `nullable()` —
 * `Override<Fresh<Cell>, { nullable: true }>`, written out.
 */
type NullableState<Cell> = {
    readonly type: Cell;
    readonly nullable: true;
    readonly hasDefault: false;
    readonly primary: false;
    readonly generated: false;
};

/** The state a serial-style declaration (fresh plus `hasDefault`) reaches after `nullable()`. */
type NullableDefaultedState<Cell> = {
    readonly type: Cell;
    readonly nullable: true;
    readonly hasDefault: true;
    readonly primary: false;
    readonly generated: false;
};

// --- every family class survives nullable() ---

const nullableText = text().nullable();
const nullableVarchar = varchar().nullable();
const nullableCitext = citext().nullable();
const nullableUuid = uuid().nullable();
const nullableInteger = integer().nullable();
const nullableSerial = serial().nullable();
const nullableReal = real().nullable();
const nullableBigint = bigint().nullable();
const nullableBigserial = bigserial().nullable();
const nullableNumeric = numeric().nullable();
const nullableEnum = enumType("plan", ["free", "pro"]).nullable();
const nullableBoolean = boolean().nullable();
const nullableBytea = bytea().nullable();
const nullableJsonb = jsonb<{ age: number }>().nullable();
const nullableJson = json<{ note: string }>().nullable();
const nullableTimestamptz = timestamptz().nullable();
const nullableTimestamp = timestamp().nullable();
const nullableDate = date().nullable();
const nullableTime = time().nullable();
const nullableVector = vector(3).nullable();
const nullableTsvector = tsvector().nullable();
const nullableEncrypted = text().encrypted().nullable();
const nullableArray = integer().array().nullable();

type _TextFamilyKeepsItsClass = [
    Expect<Equal<typeof nullableText, TextColumnDefinition<NullableState<string>, "text">>>,
    Expect<Equal<typeof nullableVarchar, TextColumnDefinition<NullableState<string>, "varchar">>>,
    Expect<Equal<typeof nullableCitext, TextColumnDefinition<NullableState<string>, "citext">>>,
    Expect<Equal<typeof nullableUuid, TextColumnDefinition<NullableState<string>, "uuid">>>,
];

type _NumericFamilyKeepsItsClass = [
    Expect<Equal<typeof nullableInteger, NumericColumnDefinition<NullableState<number>, "int4">>>,
    Expect<Equal<typeof nullableReal, NumericColumnDefinition<NullableState<number>, "float4">>>,

    // A serial carries `hasDefault` from the start and keeps it.
    Expect<Equal<typeof nullableSerial, NumericColumnDefinition<NullableDefaultedState<number>, "serial">>>,

    // The int8 pair rides the subclass that declares the decodes, and
    // `numeric` the subclass that declares precision and scale —
    // neither collapses to the family class.
    Expect<Equal<typeof nullableBigint, BigintColumnDefinition<NullableState<string>, "int8">>>,
    Expect<Equal<typeof nullableBigserial, BigintColumnDefinition<NullableDefaultedState<string>, "bigserial">>>,
    Expect<Equal<typeof nullableNumeric, DecimalColumnDefinition<NullableState<string>>>>,
];

type _EveryOtherFamilyKeepsItsClass = [
    Expect<Equal<typeof nullableEnum, EnumColumnDefinition<NullableState<"free" | "pro">>>>,
    Expect<Equal<typeof nullableBoolean, BooleanColumnDefinition<NullableState<boolean>>>>,
    Expect<Equal<typeof nullableBytea, BinaryColumnDefinition<NullableState<Uint8Array>>>>,
    Expect<Equal<typeof nullableJsonb, JsonColumnDefinition<NullableState<{ age: number }>, "jsonb">>>,
    Expect<Equal<typeof nullableJson, JsonColumnDefinition<NullableState<{ note: string }>, "json">>>,
    Expect<Equal<typeof nullableTimestamptz, TemporalColumnDefinition<NullableState<Instant>, "timestamptz">>>,
    Expect<Equal<typeof nullableTimestamp, TemporalColumnDefinition<NullableState<LocalDateTime>, "timestamp">>>,
    Expect<Equal<typeof nullableDate, TemporalColumnDefinition<NullableState<LocalDate>, "date">>>,
    Expect<Equal<typeof nullableTime, TemporalColumnDefinition<NullableState<LocalTime>, "time">>>,
    Expect<Equal<typeof nullableVector, VectorColumnDefinition<NullableState<readonly number[]>>>>,
    Expect<Equal<typeof nullableTsvector, TsVectorColumnDefinition<NullableState<string>>>>,
    Expect<Equal<typeof nullableEncrypted, EncryptedColumnDefinition<NullableState<string>>>>,
    Expect<Equal<typeof nullableArray, ArrayColumnDefinition<NullableState<readonly number[]>>>>,
];

// --- chain order is free: a family modifier before or after a shared one ---

const oneOfThenNullable = text().oneOf(["a", "b"]).nullable();
const nullableThenOneOf = text().nullable().oneOf(["a", "b"]);
const asNumberThenNullable = bigint().asNumber().nullable();
const nullableThenAsNumber = bigint().nullable().asNumber();
const configurationThenNullable = tsvector().configuration("english").nullable();
const nullableThenConfiguration = tsvector().nullable().configuration("english");
const identityThenPrimaryKey = integer().identity().primaryKey();
const primaryKeyThenIdentity = integer().primaryKey().identity();

type IdentityPrimaryKeyState = {
    readonly type: number;
    readonly nullable: false;
    readonly hasDefault: false;
    readonly primary: true;
    readonly generated: true;
};

type _ChainOrderIsFree = [
    Expect<Equal<typeof oneOfThenNullable, TextColumnDefinition<NullableState<"a" | "b">, "text">>>,
    Expect<Equal<typeof nullableThenOneOf, TextColumnDefinition<NullableState<"a" | "b">, "text">>>,

    Expect<Equal<typeof asNumberThenNullable, BigintColumnDefinition<NullableState<number>, "int8">>>,
    Expect<Equal<typeof nullableThenAsNumber, BigintColumnDefinition<NullableState<number>, "int8">>>,

    // `configuration()` rewrites no phantom, so these two are the
    // same instantiation outright.
    Expect<Equal<typeof configurationThenNullable, TsVectorColumnDefinition<NullableState<string>>>>,
    Expect<Equal<typeof nullableThenConfiguration, TsVectorColumnDefinition<NullableState<string>>>>,
    Expect<Equal<typeof configurationThenNullable, typeof nullableThenConfiguration>>,

    Expect<Equal<typeof identityThenPrimaryKey, NumericColumnDefinition<IdentityPrimaryKeyState, "int4">>>,
    Expect<Equal<typeof primaryKeyThenIdentity, NumericColumnDefinition<IdentityPrimaryKeyState, "int4">>>,
];

// --- default() and primaryKey() return the family class too ---

const defaultedText = text().default("x");
const defaultedNumeric = numeric(10, 2).default("1.00");
const primaryText = uuid().primaryKey();
const primaryBigint = bigint().primaryKey();

type _DefaultAndPrimaryKeyKeepTheClass = [
    Expect<Equal<typeof defaultedText, TextColumnDefinition<{
        readonly type: string;
        readonly nullable: false;
        readonly hasDefault: true;
        readonly primary: false;
        readonly generated: false;
    }, "text">>>,
    Expect<Equal<typeof defaultedNumeric, DecimalColumnDefinition<{
        readonly type: string;
        readonly nullable: false;
        readonly hasDefault: true;
        readonly primary: false;
        readonly generated: false;
    }>>>,
    Expect<Equal<typeof primaryText, TextColumnDefinition<{
        readonly type: string;
        readonly nullable: false;
        readonly hasDefault: false;
        readonly primary: true;
        readonly generated: false;
    }, "uuid">>>,
    Expect<Equal<typeof primaryBigint, BigintColumnDefinition<{
        readonly type: string;
        readonly nullable: false;
        readonly hasDefault: false;
        readonly primary: true;
        readonly generated: false;
    }, "int8">>>,
];

// --- the fact modifiers return `this`: the literal state survives untouched ---

const narrowedText = text().oneOf(["a", "b"]);
const narrowedThenUnique = narrowedText.unique();
const narrowedThenIndex = narrowedText.index();
const narrowedThenComment = narrowedText.comment("x");
const narrowedThenCollate = narrowedText.collate("C");
const narrowedThenReferences = narrowedText.references(() => teams.name);

type _FactModifiersKeepTheLiteralState = [
    Expect<Equal<typeof narrowedThenUnique, typeof narrowedText>>,
    Expect<Equal<typeof narrowedThenIndex, typeof narrowedText>>,
    Expect<Equal<typeof narrowedThenComment, typeof narrowedText>>,
    Expect<Equal<typeof narrowedThenCollate, typeof narrowedText>>,
    Expect<Equal<typeof narrowedThenReferences, typeof narrowedText>>,
];

// --- the widened receiver falls back to the base, never to a union of family classes ---

/**
 * Never called: a helper parameter typed over the whole family union,
 * as a generic column helper would declare it.
 */
function nullableOverTheBase(column: ColumnDefinition<ColumnState, ColumnFamily, string>)
{
    return column.nullable();
}

/** Never called: the scalar base widened the same way — `array()` is what it loses. */
function nullableOverTheScalarBase(column: ScalarColumnDefinition<ColumnState, ColumnFamily, string>)
{
    return column.nullable();
}

type _WidenedReceiverKeepsTheBase = [
    Expect<Equal<ReturnType<typeof nullableOverTheBase>, ColumnDefinition<Override<ColumnState, { nullable: true }>, ColumnFamily, string>>>,

    // A scalar receiver over the family union is classified the same
    // way, so its `nullable()` lands on the BASE — not on the scalar
    // base, which is why `array()` is unreachable after it.
    Expect<Equal<ReturnType<typeof nullableOverTheScalarBase>, ColumnDefinition<Override<ColumnState, { nullable: true }>, ColumnFamily, string>>>,
];

// --- the type-level refusals: never where the runtime throws ---

/** Never called: `uuid().collate()` throws at declaration, so its type is read without running it. */
function collateOnUuid()
{
    return uuid().collate("C");
}

/** Never called: `nullable()` after `primaryKey()` throws at declaration. */
function nullableAfterPrimaryKey()
{
    return integer().primaryKey().nullable();
}

const collatedText = text().collate("C");

type _NeverWhereTheRuntimeThrows = [
    Expect<Equal<ReturnType<typeof collateOnUuid>, never>>,
    Expect<Equal<typeof collatedText, TextColumnDefinition<{
        readonly type: string;
        readonly nullable: false;
        readonly hasDefault: false;
        readonly primary: false;
        readonly generated: false;
    }, "text">>>,
    Expect<Equal<ReturnType<typeof nullableAfterPrimaryKey>, never>>,
];

// --- negatives: a family modifier stays with its family after a shared one ---

/** Never called: declared so the compiler checks each directive below is still an error. */
function familyModifierNegatives(): void
{
    // @ts-expect-error — the decodes are the int8 pair's: a text declaration has no asNumber().
    text().nullable().asNumber();

    // @ts-expect-error — oneOf is the text family's: a numeric declaration has no oneOf().
    integer().nullable().oneOf(["a"]);

    // A concrete declaration is accepted by the widened parameter; it
    // is the RESULT that has lost `array()`.
    const widenedThenNullable = nullableOverTheScalarBase(integer());

    // @ts-expect-error — the base has no array(): a widened scalar receiver loses it after nullable().
    widenedThenNullable.array();
}

describe("WithState — the shared modifiers keep the receiver's family class", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded
        // and consumes each matrix so `noUnusedLocals` keeps them
        // honest. `bun run typecheck` is what enforces the pins.
        const textFamilyKeepsItsClass: _TextFamilyKeepsItsClass = [true, true, true, true];
        const numericFamilyKeepsItsClass: _NumericFamilyKeepsItsClass = [true, true, true, true, true, true];
        const everyOtherFamilyKeepsItsClass: _EveryOtherFamilyKeepsItsClass = [
            true, true, true, true, true, true, true, true, true, true, true, true, true,
        ];
        const chainOrderIsFree: _ChainOrderIsFree = [true, true, true, true, true, true, true, true, true];
        const defaultAndPrimaryKeyKeepTheClass: _DefaultAndPrimaryKeyKeepTheClass = [true, true, true, true];
        const factModifiersKeepTheLiteralState: _FactModifiersKeepTheLiteralState = [true, true, true, true, true];
        const widenedReceiverKeepsTheBase: _WidenedReceiverKeepsTheBase = [true, true];
        const neverWhereTheRuntimeThrows: _NeverWhereTheRuntimeThrows = [true, true, true];

        expect([
            textFamilyKeepsItsClass, numericFamilyKeepsItsClass, everyOtherFamilyKeepsItsClass, chainOrderIsFree,
            defaultAndPrimaryKeyKeepTheClass, factModifiersKeepTheLiteralState, widenedReceiverKeepsTheBase,
            neverWhereTheRuntimeThrows,
        ].flat()).not.toContain(false);
        expect(typeof nullableOverTheBase).toBe("function");
        expect(typeof nullableOverTheScalarBase).toBe("function");
        expect(typeof collateOnUuid).toBe("function");
        expect(typeof nullableAfterPrimaryKey).toBe("function");
        expect(typeof familyModifierNegatives).toBe("function");
    });
});
