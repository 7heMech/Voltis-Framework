import { WriteOrderCycleError } from "@voltis/modules/Database/Errors/WriteOrderCycleError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import { ColumnOwnership } from "@voltis/modules/Database/Schema/ColumnOwnership";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";

/** Whether a cycle among the tables being ordered is refused or broken by name. */
type CyclePolicy = "refuse" | "break-by-name";

/**
 * The order a commit's writes go out in, set by the foreign keys among
 * the tables it writes: INSERTs first, a referenced table's before
 * those of the tables that reference it; then UPDATEs, in the same
 * table order; then DELETEs, the referencing tables' first, since that
 * phase orders its tables the same way and then reverses them. Tables
 * no foreign key relates go by name (reversed, in the DELETE phase), so
 * two commits writing the same tables reach them in the same order.
 * Within a table, writes keep their staging order, so a
 * self-referencing table writes a parent first when it was staged
 * first.
 *
 * A foreign key declared `deferrable initially deferred` is checked at
 * COMMIT, so it orders nothing. A cycle of the others is refused with
 * `WriteOrderCycleError` where the order is needed: among tables that
 * all gain rows in the commit, or all lose them. An UPDATE changes no
 * key, so it needs no order, and a cycle among tables that are only
 * updated is ordered by name.
 */
export class WriteOrder
{
    public static readonly displayName: string = "WriteOrder";

    // Read once per table: a table's foreign keys are fixed when its
    // declaration loads.
    private readonly orderingParentsByTable: WeakMap<TableDefinition, readonly TableDefinition[]> = new WeakMap();

    public order(writes: readonly PlannedWrite[]): readonly PlannedWrite[]
    {
        const inserts = writes.filter((write) => write.operation === "insert");
        const updates = writes.filter((write) => write.operation === "update");
        // A removal's part rows go in the DELETE phase, ordered by their
        // tables like any other DELETE: parts before their owners.
        const deletes = writes.filter((write) => write.operation === "delete" || write.operation === "delete-parts");

        return [
            ...WriteOrder.inTableOrder(inserts, this.orderTables(WriteOrder.tablesOf(inserts), "refuse")),
            ...WriteOrder.inTableOrder(updates, this.orderTables(WriteOrder.tablesOf(updates), "break-by-name")),
            ...WriteOrder.inTableOrder(deletes, [...this.orderTables(WriteOrder.tablesOf(deletes), "refuse")].reverse()),
        ];
    }

    /**
     * The tables, each placed once every table it references is placed,
     * and of the tables ready together the first by name. When none is
     * ready, the policy decides between refusing the cycle and placing
     * the first unplaced table by name.
     */
    private orderTables(tables: readonly TableDefinition[], cyclePolicy: CyclePolicy): readonly TableDefinition[]
    {
        const unplacedTables = WriteOrder.sortedByName(tables);
        const orderedTables: TableDefinition[] = [];

        while (unplacedTables.length > 0)
        {
            let nextIndex = unplacedTables.findIndex(
                (table) => this.unplacedParentsOf(table, unplacedTables).length === 0
            );

            if (nextIndex === -1)
            {
                if (cyclePolicy === "refuse")
                {
                    throw new WriteOrderCycleError(
                        this.findCycle(unplacedTables).map((table) => PersistedSubject.tableNameOf(table))
                    );
                }

                nextIndex = 0;
            }

            orderedTables.push(...unplacedTables.splice(nextIndex, 1));
        }

        return orderedTables;
    }

    /**
     * A cycle among unplaced tables that all still wait on an unplaced
     * table they reference: following those references, the first by
     * name each time, from the first table by name comes back to a table
     * already passed, and the tables from there on form the cycle.
     */
    private findCycle(unplacedTables: readonly TableDefinition[]): readonly TableDefinition[]
    {
        const walkedTables: TableDefinition[] = [];
        let currentTable: TableDefinition | undefined = unplacedTables[0];

        while (currentTable !== undefined && walkedTables.includes(currentTable) === false)
        {
            walkedTables.push(currentTable);

            const referencedTables = this.unplacedParentsOf(currentTable, unplacedTables);

            currentTable = unplacedTables.find((table) => referencedTables.includes(table));
        }

        return currentTable === undefined ? walkedTables : walkedTables.slice(walkedTables.indexOf(currentTable));
    }

    private unplacedParentsOf(table: TableDefinition, unplacedTables: readonly TableDefinition[]): readonly TableDefinition[]
    {
        return this.orderingParentsOf(table).filter((parentTable) => unplacedTables.includes(parentTable));
    }

    /**
     * The other tables a table's foreign keys reference, leaving out the
     * keys checked at COMMIT. A target that no table reference built —
     * one `schema:validate` reports — orders nothing here; the database
     * still checks the key.
     */
    private orderingParentsOf(table: TableDefinition): readonly TableDefinition[]
    {
        const knownParents = this.orderingParentsByTable.get(table);

        if (knownParents !== undefined)
        {
            return knownParents;
        }

        const parentTables: TableDefinition[] = [];

        for (const foreignKey of table.foreignKeys)
        {
            if (foreignKey.deferrable === ConstraintDeferrability.InitiallyDeferred)
            {
                continue;
            }

            // A composite key references columns of one table, so its
            // first column names that table.
            const [firstTarget] = foreignKey.target();
            const parentTable = firstTarget === undefined ? null : ColumnOwnership.ownerOf(firstTarget)?.$definition ?? null;

            if (parentTable !== null && parentTable !== table && parentTables.includes(parentTable) === false)
            {
                parentTables.push(parentTable);
            }
        }

        this.orderingParentsByTable.set(table, parentTables);

        return parentTables;
    }

    /** The tables the writes touch, in the order each is first written. */
    private static tablesOf(writes: readonly PlannedWrite[]): readonly TableDefinition[]
    {
        const tables: TableDefinition[] = [];

        for (const write of writes)
        {
            if (tables.includes(write.binding.table) === false)
            {
                tables.push(write.binding.table);
            }
        }

        return tables;
    }

    private static inTableOrder(writes: readonly PlannedWrite[], orderedTables: readonly TableDefinition[]): readonly PlannedWrite[]
    {
        return orderedTables.flatMap((table) => writes.filter((write) => write.binding.table === table));
    }

    /**
     * The tables sorted by name (`schema.name` when a table declares a
     * schema, the bare name otherwise), so that every commit on every
     * server reaches the same tables in the same order. Two tables
     * share a name only when one table is declared twice, and those
     * keep the order they came in.
     *
     * `<` compares the names one UTF-16 code unit at a time, not by
     * locale, so `order_items` sorts before `orders` because `_` is
     * below `s`, and every capital sorts before every lower-case
     * letter. The choice is deliberate: `localeCompare` follows the
     * runtime's locale, so two servers could order the same tables
     * differently.
     */
    private static sortedByName(tables: readonly TableDefinition[]): TableDefinition[]
    {
        return [...tables].sort((left, right) =>
        {
            const leftName = PersistedSubject.tableNameOf(left);
            const rightName = PersistedSubject.tableNameOf(right);

            // The comparator contract `sort` expects: a negative result
            // places `left` first, a positive one places `right` first,
            // and zero leaves the pair in the order it came in, because
            // `sort` is stable.
            if (leftName === rightName)
            {
                return 0;
            }

            return leftName < rightName ? -1 : 1;
        });
    }
}
