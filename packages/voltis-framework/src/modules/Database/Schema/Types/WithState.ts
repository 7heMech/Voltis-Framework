import type { ArrayColumnDefinition } from "@voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import type { BigintColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import type { BinaryColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BinaryColumnDefinition";
import type { BooleanColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BooleanColumnDefinition";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { DecimalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/DecimalColumnDefinition";
import type { EncryptedColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EncryptedColumnDefinition";
import type { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import type { JsonColumnDefinition } from "@voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import type { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { TemporalColumnDefinition, TemporalSqlType } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { TsVectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import type { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";

/**
 * `true` for a union of literals, `false` for one literal — checked
 * against the whole type, so it must not distribute on its way in.
 */
type IsUnion<Type, Whole = Type> = Type extends unknown ? ([Whole] extends [Type] ? false : true) : never;

/**
 * The family class a `family` / `sqlType` pair names, over a new state.
 * Every family has one class, except the numeric family: its int8 pair
 * (`bigint()`, `bigserial()`) rides the subclass that declares the
 * decodes, and `numeric` rides the subclass that declares precision
 * and scale. A pair no declaration produces keeps the base.
 */
type FamilyDeclaration<Family extends ColumnFamily, SqlType extends string, NewState extends ColumnState> =
    Family extends "numeric"
        ? (SqlType extends "int8" | "bigserial" ? BigintColumnDefinition<NewState, SqlType>
            : SqlType extends "numeric" ? DecimalColumnDefinition<NewState>
            : NumericColumnDefinition<NewState, SqlType>)
    : Family extends "text" ? TextColumnDefinition<NewState, SqlType>
    : Family extends "enum" ? EnumColumnDefinition<NewState>
    : Family extends "boolean" ? BooleanColumnDefinition<NewState>
    : Family extends "temporal" ? (SqlType extends TemporalSqlType ? TemporalColumnDefinition<NewState, SqlType> : ColumnDefinition<NewState, Family, SqlType>)
    : Family extends "jsonb" ? (SqlType extends "jsonb" | "json" ? JsonColumnDefinition<NewState, SqlType> : ColumnDefinition<NewState, Family, SqlType>)
    : Family extends "binary" ? BinaryColumnDefinition<NewState>
    : Family extends "array" ? ArrayColumnDefinition<NewState>
    : Family extends "vector" ? VectorColumnDefinition<NewState>
    : Family extends "fulltext" ? TsVectorColumnDefinition<NewState>
    : Family extends "encrypted" ? EncryptedColumnDefinition<NewState>
    : ColumnDefinition<NewState, Family, SqlType>;

/**
 * The receiver's own family class over a new phantom state — what the
 * shared modifiers (`nullable()`, `default()`, `primaryKey()`) return,
 * so a family modifier may follow a shared one: `text().nullable().oneOf([...])`
 * and `text().oneOf([...]).nullable()` both type as a text declaration.
 *
 * The receiver is classified by its `$family` and `$sqlType` literals,
 * never by its structure. Structural branches (`Definition extends
 * TextColumnDefinition<…>`) are circular here: deciding them needs the
 * type of the very modifier whose return type is being computed, and
 * the compiler refuses the annotation. The literal pair needs two
 * declared properties and nothing else, and it is the same key the
 * grammar and the decoder dispatch on. It only works while each family
 * class keeps a literal `family` (a class whose family widened to the
 * union would fall back to the base), and while the numeric family stays
 * the one family split across classes — `FamilyDeclaration` is where a
 * new class, or a new SQL type on a numeric subclass, is registered.
 *
 * A receiver whose family is a union — the abstract base typed over
 * `ColumnFamily`, as a helper parameter is — keeps the base's surface
 * rather than becoming a union of every family class.
 *
 * Type-only imports throughout: the base class module imports this
 * file, and a value import of a subclass from here would be an ESM
 * load-order failure.
 */
export type WithState<Definition, NewState extends ColumnState> =
    Definition extends { readonly $family: infer Family extends ColumnFamily; readonly $sqlType: infer SqlType extends string }
        ? (IsUnion<Family> extends true ? ColumnDefinition<NewState, Family, SqlType> : FamilyDeclaration<Family, SqlType, NewState>)
        : never;
