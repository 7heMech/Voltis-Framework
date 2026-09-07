import type { BooleanExpression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { JsonExpression } from "@voltis/modules/Database/Query/Expressions/JsonExpression";
import type { JsonLeafExpression } from "@voltis/modules/Database/Query/Expressions/JsonLeafExpression";
import type { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";

/**
 * The jsonb family's operators. `field` / `path` descend into the
 * declared shape; the update expressions produce a new document for
 * `update().set(...)`.
 */
export interface JsonbOperators<Refs extends string, Shape>
{
    field<Key extends keyof Shape & string>(key: Key): JsonLeafExpression<Shape[Key] | null, Refs>;
    path(...keys: readonly string[]): JsonLeafExpression<unknown, Refs>;
    contains(partial: Partial<Shape> & DatabaseValue): BooleanExpression<Refs>;
    containedBy(whole: Partial<Shape> & DatabaseValue): BooleanExpression<Refs>;
    hasKey(key: string): BooleanExpression<Refs>;
    hasAnyKey(keys: readonly string[]): BooleanExpression<Refs>;
    hasAllKeys(keys: readonly string[]): BooleanExpression<Refs>;
    pathExists(jsonPath: string): BooleanExpression<Refs>;
    arrayLength(): NumericExpression<number | null, Refs>;
    setField<Key extends keyof Shape & string>(key: Key, value: Shape[Key] & DatabaseValue): JsonExpression<Shape, Refs>;
    setPath(keys: readonly string[], value: DatabaseValue): JsonExpression<Shape, Refs>;
    merge(partial: Partial<Shape> & DatabaseValue): JsonExpression<Shape, Refs>;
    removeKey(key: string): JsonExpression<Shape, Refs>;
    removePath(keys: readonly string[]): JsonExpression<Shape, Refs>;
}
