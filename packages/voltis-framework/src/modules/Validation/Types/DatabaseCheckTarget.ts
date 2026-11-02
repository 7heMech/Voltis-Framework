import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { TableReference } from "@voltis/modules/Database/Schema/TableReference";

/**
 * A `.unique()` / `.exists()` check as resolved when the chain is built
 * (`DatabaseRowProbe.resolveTarget`): the table reference and column to
 * query, the column's value domain, the connection the table declares,
 * and the conditions the `ignore` and `where` options add.
 * `ignoreValue` is kept beside its condition because it is part of the
 * key identical checks share a query under. `includesRetiredRows` is
 * whether a soft-delete table's retired rows count.
 */
export type DatabaseCheckTarget = {
    readonly table: TableReference<string, ColumnDefinitions>;
    readonly column: Expression<unknown, string, boolean, string>;
    readonly sqlType: string;
    readonly decode: DeclaredDecode;
    readonly connectionName: string | null;
    readonly ignoreValue: string | number | bigint | null;
    readonly ignoreCondition: Expression<boolean | null, string, boolean> | null;
    readonly where: Expression<boolean | null, string, boolean> | null;
    readonly includesRetiredRows: boolean;
};
