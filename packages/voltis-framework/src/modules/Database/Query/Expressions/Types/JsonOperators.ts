import type { JsonExpression } from "#voltis/modules/Database/Query/Expressions/JsonExpression";
import type { JsonLeafExpression } from "#voltis/modules/Database/Query/Expressions/JsonLeafExpression";
import type { NumericExpression } from "#voltis/modules/Database/Query/Expressions/NumericExpression";

/**
 * What a `json` column gives: exactly what Postgres gives the type —
 * path access (read as jsonb, so a leaf keeps its typed comparison),
 * `json_array_length`, and the one visible cast to the rest. No
 * equality, no ordering, no containment, no key tests and no update
 * expressions: `json` has none of those operators, and `jsonb()` —
 * or `toJsonb()` on the value — is the way to them.
 */
export interface JsonOperators<Refs extends string, Shape>
{
    field<Key extends keyof Shape & string>(key: Key): JsonLeafExpression<Shape[Key] | null, Refs>;
    path(...keys: readonly string[]): JsonLeafExpression<unknown, Refs>;
    arrayLength(): NumericExpression<number | null, Refs>;
    toJsonb(): JsonExpression<Shape, Refs>;
}

/**
 * The type half of the `json` narrowing. One class carries the whole
 * jsonb surface, and the members `json` lacks cannot be hidden by
 * leaving an interface out of the lens — the base `Expression` class
 * type itself declares equality and ordering — so a `json` reference
 * intersects them with `never` instead: the call fails to compile
 * ("not callable"), while the reference stays an `Expression` for
 * every position that takes one. The runtime refuses the same members
 * by name — the doubled-refusal rule.
 */
export type JsonRefusedMembers = {
    readonly eq: never;
    readonly ne: never;
    readonly in: never;
    readonly notIn: never;
    readonly isDistinctFrom: never;
    readonly isNotDistinctFrom: never;
    readonly asc: never;
    readonly desc: never;
    readonly contains: never;
    readonly containedBy: never;
    readonly hasKey: never;
    readonly hasAnyKey: never;
    readonly hasAllKeys: never;
    readonly pathExists: never;
    readonly setField: never;
    readonly setPath: never;
    readonly merge: never;
    readonly removeKey: never;
    readonly removePath: never;
};
