import { describe, expect, test } from "bun:test";

import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { avg } from "@voltis/modules/Database/Query/Helpers/avg";
import { boolAnd } from "@voltis/modules/Database/Query/Helpers/boolAnd";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";

/**
 * Which operators a column reference OFFERS, per family. The lens is
 * what makes a wrong query a compile error rather than a server error
 * — a text column with no `gt`, a uuid with no patterns, a `json`
 * column with no equality — and it is the half of the doubled
 * refusals that costs nothing at runtime.
 *
 * The teeth are in `bun run typecheck`.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

// --- what each family's return types promise ---

declare const allActive: ReturnType<typeof boolAnd<"users">>;

type _ResultTypes = [
    // An aggregate's cell type says what a row will actually carry.
    Expect<Equal<ReturnType<typeof count>["$type"], number>>,

    // Regression: bool_and over zero rows is NULL, so its cell is nullable
    // and it makes no never-null promise the keyset guard could read.
    Expect<Equal<typeof allActive["$type"], boolean | null>>,
    Expect<Equal<typeof allActive["$neverNull"], false>>,

    // avg() over an integer column answers a numeric STRING under the
    // pinned type map — an exact value, never bent through a float.
    Expect<Equal<typeof averagedInteger["$type"], string | null>>,
];

declare const averagedInteger: ReturnType<typeof avg<typeof users.loginCount>>;

// --- round(): the places form answers a numeric STRING ---

declare const roundedBare: ReturnType<typeof users.balance.round>;

type _RoundTypes = [
    // A numeric receiver's bare round keeps its own cell type; the
    // places form's numeric-string result is pinned where it is
    // emitted, since the overload is not reachable through ReturnType.
    Expect<Equal<typeof roundedBare["$type"], string>>,
];

// --- coalesce() derives never-nullness rather than claiming it ---

declare const coalescedWithValue: ReturnType<typeof coalesce<[typeof users.name, string]>>;
declare const coalescedWithNullable: ReturnType<typeof coalesce<[typeof users.name, typeof users.updatedAt]>>;

type _CoalesceNeverNull = [
    // Regression: derived, not claimed — the keyset guard reads this.
    Expect<Equal<typeof coalescedWithValue["$neverNull"], true>>,
    Expect<Equal<typeof coalescedWithNullable["$neverNull"], false>>,
];

// --- negatives: what each lens must refuse ---

function _operatorNegatives(): void
{
    // @ts-expect-error — a text column has no ordered comparison.
    users.email.gt("a");

    // @ts-expect-error — a boolean column has no pattern operators.
    users.active.like("a%");

    // @ts-expect-error — a uuid is text with no pattern operators.
    users.externalId.like("a%");

    // @ts-expect-error — an enum has no pattern operators either.
    users.plan.like("fr%");

    // @ts-expect-error — a json column has no equality; jsonb() or toJsonb() does.
    users.doc.eq({ note: "x" });

    // @ts-expect-error — nor containment.
    users.doc.contains({ note: "x" });

    // @ts-expect-error — nor ordering.
    users.doc.asc();

    // @ts-expect-error — an encrypted column cannot be compared by value.
    users.journal.eq("secret");

    // @ts-expect-error — a comparand of the wrong type.
    users.email.eq(5);

    // @ts-expect-error — `plan` is a literal union, not any string.
    users.plan.eq("gold");

    // @ts-expect-error — eq() takes no null: `= null` matches nothing.
    users.name.eq(null);

    // @ts-expect-error — nor does an ordered comparison.
    users.loginCount.gt(null);

    // @ts-expect-error — an encrypted column is not a comparand either.
    users.email.eq(users.journal);
}

/**
 * Two refusals are RUNTIME-only, deliberately: `in()` on a vector and
 * `asc()` on an encrypted column are both declared by the expression
 * base, so the lens cannot remove them without removing them from
 * every family. Their guards are pinned beside the expression classes;
 * naming them here keeps the split visible.
 */
function _runtimeOnlyRefusals(): void
{
    users.embedding.in([[1, 2, 3]] as never);
    users.journal.asc();
}

function _positiveOperatorCalls(): void
{
    // isNull() is available on EVERY column, nullable or not — a
    // runtime guard there would refuse a legal, if pointless, query.
    users.email.isNull();
    users.id.isNull();
    users.journal.isNull();

    // The json column keeps exactly what the type does have.
    users.doc.field("note");
    users.doc.arrayLength();
    users.doc.toJsonb().contains({ note: "x" });

    // The jsonb column keeps the lot.
    users.meta.contains({ age: 1 });
    users.meta.field("age").gt(1);

    // A null-safe comparison DOES take null.
    users.name.isDistinctFrom(null);
}

describe("the column operator lenses", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        const resultTypes: _ResultTypes = [true, true, true, true];
        const roundTypes: _RoundTypes = [true];
        const coalesceNeverNull: _CoalesceNeverNull = [true, true];

        expect([resultTypes, roundTypes, coalesceNeverNull].flat()).not.toContain(false);
        expect(typeof _operatorNegatives).toBe("function");
        expect(typeof _positiveOperatorCalls).toBe("function");
        expect(typeof _runtimeOnlyRefusals).toBe("function");
        expect(builders).toBeInstanceOf(QueryBuilderFactory);
    });
});
