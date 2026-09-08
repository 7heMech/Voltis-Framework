import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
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
 *
 * An encrypted column is the exception: it takes a plain value — its
 * plaintext, encrypted at the execution boundary — or `excluded()` of
 * itself, the token the statement bound. Any other expression would
 * store whatever the database computed, in the clear.
 */
export type AssignableValue<Cell, Refs extends string, Family extends ColumnFamily = ColumnFamily> =
    Family extends "encrypted"
        ? Cell | ExcludedAssignment<Cell>
        : Cell | {
            readonly $type: Cell;
            readonly $refs: Refs;
            readonly node: ExpressionNode;
            readonly referencedAliases: readonly string[];
        };

/** The one expression an encrypted column accepts: `excluded()` of a column of the same cell type — the runtime holds it to the same purpose. */
type ExcludedAssignment<Cell> = {
    readonly $type: Cell;
    readonly $excluded: true;
};

/** The `values()` / `thenInsert()` shape: `$insert`'s keys, each accepting a value or an expression. */
export type InsertValues<Definitions extends ColumnDefinitions, Refs extends string> =
    & { readonly [Name in RequiredInsertKeys<Definitions>]: AssignableValue<CellType<Definitions[Name]["$state"]>, Refs, Definitions[Name]["$family"]> }
    & { readonly [Name in Exclude<keyof Definitions, RequiredInsertKeys<Definitions>>]?: AssignableValue<CellType<Definitions[Name]["$state"]>, Refs, Definitions[Name]["$family"]> };

/** The `set()` / `thenUpdate()` / `doUpdate` shape: every column optional, each accepting a value or an expression. */
export type UpdateValues<Definitions extends ColumnDefinitions, Refs extends string> = {
    readonly [Name in keyof Definitions]?: AssignableValue<CellType<Definitions[Name]["$state"]>, Refs, Definitions[Name]["$family"]>;
};
