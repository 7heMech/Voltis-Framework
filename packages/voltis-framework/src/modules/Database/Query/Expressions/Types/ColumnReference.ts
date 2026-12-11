import type { ArrayOperators } from "#voltis/modules/Database/Query/Expressions/Types/ArrayOperators";
import type { BooleanOperators } from "#voltis/modules/Database/Query/Expressions/Types/BooleanOperators";
import type { CellType } from "#voltis/modules/Database/Schema/Types/CellType";
import type { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { EncryptedColumn } from "#voltis/modules/Database/Query/Expressions/Columns/EncryptedColumn";
import type { EqualityOperators } from "#voltis/modules/Database/Query/Expressions/Types/EqualityOperators";
import type { Expression } from "#voltis/modules/Database/Query/Expressions/Expression";
import type { FullTextOperators } from "#voltis/modules/Database/Query/Expressions/Types/FullTextOperators";
import type { JsonbOperators } from "#voltis/modules/Database/Query/Expressions/Types/JsonbOperators";
import type { JsonRefusedMembers } from "#voltis/modules/Database/Query/Expressions/Types/JsonOperators";
import type { NullableOperators } from "#voltis/modules/Database/Query/Expressions/Types/NullableOperators";
import type { NumericOperators } from "#voltis/modules/Database/Query/Expressions/Types/NumericOperators";
import type { OrderedOperators } from "#voltis/modules/Database/Query/Expressions/Types/OrderedOperators";
import type { TemporalOperators } from "#voltis/modules/Database/Query/Expressions/Types/TemporalOperators";
import type { TextOperators } from "#voltis/modules/Database/Query/Expressions/Types/TextOperators";
import type { VectorOperators } from "#voltis/modules/Database/Query/Expressions/Types/VectorOperators";

/** The element type of an array cell. */
type ElementOf<Type> = NonNullable<Type> extends readonly (infer Element)[] ? Element : never;

/**
 * The identity every column reference carries beside its expression
 * surface: its table alias, its property name, its declaration state
 * and family, and its SQL type — every one a phantom the selection
 * machinery reads.
 */
export type ColumnCore<Alias extends string, Name extends string, State extends ColumnState, Family extends ColumnFamily, SqlType extends string> =
    & Expression<CellType<State>, Alias, false>
    & {
        readonly $table: Alias;
        readonly $column: Name;
        readonly $state: State;
        readonly $family: Family;
        readonly $sqlType: SqlType;
    };

/**
 * What `users.email` IS to the type system: the column's identity plus
 * the operator surface its family and state admit — an intersection
 * selected per family, each branch a conditional over ONE literal. The
 * runtime column classes carry the whole family surface and
 * `implements` these interfaces; this type is the lens over them, the
 * same discipline as row generics. The encrypted family is its own
 * lens: its class refuses the comparison and ordering members with
 * `never` parameters, so nothing needs hiding.
 */
export type ColumnReference<Alias extends string, Name extends string, State extends ColumnState, Family extends ColumnFamily, SqlType extends string> =
    Family extends "encrypted" ? EncryptedColumn<Alias, Name, State, SqlType> : PlainColumnReference<Alias, Name, State, Family, SqlType>;

type PlainColumnReference<Alias extends string, Name extends string, State extends ColumnState, Family extends ColumnFamily, SqlType extends string> =
    & ColumnCore<Alias, Name, State, Family, SqlType>
    & EqualityOperators<Alias, State["type"]>
    & NullableOperators<Alias>
    & (Family extends "numeric" ? OrderedOperators<Alias, State["type"]> & NumericOperators<Alias, State["type"]> : unknown)
    & (Family extends "temporal" ? OrderedOperators<Alias, State["type"]> & TemporalOperators<Alias, State["type"]> : unknown)
    & (Family extends "text" ? (SqlType extends "uuid" ? unknown : TextOperators<Alias>) : unknown)
    & (Family extends "boolean" ? BooleanOperators<Alias> : unknown)
    & (Family extends "jsonb" ? JsonbOperators<Alias, State["type"]> & (SqlType extends "json" ? JsonRefusedMembers : unknown) : unknown)
    & (Family extends "array" ? ArrayOperators<Alias, ElementOf<State["type"]>> : unknown)
    & (Family extends "vector" ? VectorOperators<Alias> : unknown)
    & (Family extends "fulltext" ? FullTextOperators<Alias> : unknown);
