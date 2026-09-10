import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { JsonExpression } from "@voltis/modules/Database/Query/Expressions/JsonExpression";
import type { JsonOperators } from "@voltis/modules/Database/Query/Expressions/Types/JsonOperators";

/**
 * The jsonb family's operators: everything `json` has, plus what only
 * the binary form indexes — containment, key and path-existence tests,
 * and the update expressions that produce a new document for
 * `update().set(...)`.
 */
export interface JsonbOperators<Refs extends string, Shape> extends JsonOperators<Refs, Shape>
{
    contains(partial: Partial<Shape> & DatabaseValue): BooleanExpression<Refs>;
    containedBy(whole: Partial<Shape> & DatabaseValue): BooleanExpression<Refs>;
    hasKey(key: string): BooleanExpression<Refs>;
    hasAnyKey(keys: readonly string[]): BooleanExpression<Refs>;
    hasAllKeys(keys: readonly string[]): BooleanExpression<Refs>;
    pathExists(jsonPath: string): BooleanExpression<Refs>;
    setField<Key extends keyof Shape & string>(key: Key, value: Shape[Key] & DatabaseValue): JsonExpression<Shape, Refs>;
    setPath(keys: readonly string[], value: DatabaseValue): JsonExpression<Shape, Refs>;
    merge(partial: Partial<Shape> & DatabaseValue): JsonExpression<Shape, Refs>;
    removeKey(key: string): JsonExpression<Shape, Refs>;
    removePath(keys: readonly string[]): JsonExpression<Shape, Refs>;
}
