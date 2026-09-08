import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";
import type { RequiredInsertKeys } from "@voltis/modules/Database/Schema/Types/InsertOf";

/**
 * What a column accepts in a write: a value of its cell type, or an
 * expression whose declared type is the cell's and whose references
 * stay inside `Refs` — so an expression that may be null lands only on
 * a nullable column, a column of a table outside the statement's scope
 * is refused at the call, and an untyped `sql` fragment lands nowhere
 * until its type is declared. The expression arm is structural: a
 * column reference, an `excluded()` reference and every derived
 * expression qualify alike.
 */
export type AssignableValue<Cell, Refs extends string> =
    | Cell
    | {
        readonly $type: Cell;
        readonly $refs: Refs;
        readonly node: ExpressionNode;
        readonly referencedAliases: readonly string[];
    };

/** The `values()` / `thenInsert()` shape: `$insert`'s keys, each accepting a value or an expression. */
export type InsertValues<Definitions extends ColumnDefinitions, Refs extends string> =
    & { readonly [Name in RequiredInsertKeys<Definitions>]: AssignableValue<CellType<Definitions[Name]["$state"]>, Refs> }
    & { readonly [Name in Exclude<keyof Definitions, RequiredInsertKeys<Definitions>>]?: AssignableValue<CellType<Definitions[Name]["$state"]>, Refs> };

/** The `set()` / `thenUpdate()` / `doUpdate` shape: every column optional, each accepting a value or an expression. */
export type UpdateValues<Definitions extends ColumnDefinitions, Refs extends string> = {
    readonly [Name in keyof Definitions]?: AssignableValue<CellType<Definitions[Name]["$state"]>, Refs>;
};
