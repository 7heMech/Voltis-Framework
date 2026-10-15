import { TableConstraintResolver } from "@voltis/modules/Database/Schema/Constraints/TableConstraintResolver";
import { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { SoftDeleteTable } from "@voltis/modules/Database/Schema/Types/SoftDeleteTable";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";
import type { TableOptions } from "@voltis/modules/Database/Schema/Types/TableOptions";

/**
 * Declares a table: one typed column reference per property plus the
 * `$`-prefixed metadata. Every declaration check runs here, at
 * module load — a mistake surfaces at boot, never at first query.
 *
 * A table declared with the `softDeletes` option is also typed as a
 * `SoftDeleteTable`, a mark only the types read.
 *
 * Two phases when the options carry a constraint callback: the table
 * is built from its columns first, the callbacks run against that
 * provisional reference so an index can be written against
 * `users.email`, and the final reference is built over a definition
 * that also carries what they declared. Building a reference twice is
 * a little wasted work at module load, never doubled state: the
 * constructor is pure, and the resolver hands back plain data only.
 */
export function table<
    Name extends string,
    Definitions extends ColumnDefinitions,
    SoftDeleteColumn extends (keyof Definitions & string) | undefined = undefined
>(
    name: Name,
    definitions: Definitions,
    options: TableOptions<Name, Definitions> & { readonly softDeletes?: SoftDeleteColumn } = {}
): SoftDeleteColumn extends string ? Table<Name, Definitions> & SoftDeleteTable : Table<Name, Definitions>
{
    const { indexes, uniques, checks, foreignKeys, ...declarationOptions } = options;
    const provisional = new TableDefinition(name, definitions, declarationOptions);

    // The lens cast (the `PendingQuery.rows()` precedent): the runtime
    // reference carries the column objects as own properties built from
    // exactly these definitions, and `Table` is the type that names
    // them — the cast asserts the shape the constructor just built.
    if (indexes === undefined && uniques === undefined && checks === undefined && foreignKeys === undefined)
    {
        return new TableReference(provisional, name) as unknown as SoftDeleteColumn extends string
            ? Table<Name, Definitions> & SoftDeleteTable
            : Table<Name, Definitions>;
    }

    const provisionalReference = new TableReference(provisional, name) as unknown as Table<Name, Definitions>;
    const tableLevelConstraints = new TableConstraintResolver(provisionalReference).resolve(options);

    return new TableReference(provisional.withConstraints(tableLevelConstraints), name) as unknown as SoftDeleteColumn extends string
        ? Table<Name, Definitions> & SoftDeleteTable
        : Table<Name, Definitions>;
}
