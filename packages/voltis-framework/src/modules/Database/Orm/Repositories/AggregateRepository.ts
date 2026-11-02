import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import type { AggregateRepositoryContract } from "@voltis/modules/Database/Orm/Contracts/AggregateRepositoryContract";
import { PartBindings } from "@voltis/modules/Database/Orm/Parts/PartBindings";
import { PartLoader } from "@voltis/modules/Database/Orm/Parts/PartLoader";
import { PartSet } from "@voltis/modules/Database/Orm/Parts/PartSet";
import { EntityPersistence } from "@voltis/modules/Database/Orm/Repositories/Internal/EntityPersistence";
import { RepositoryCore } from "@voltis/modules/Database/Orm/Repositories/RepositoryCore";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { OwnedPartBinding } from "@voltis/modules/Database/Orm/Types/OwnedPartBinding";
import type { AggregateRepositoryClass, PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { ObjectBinding } from "@voltis/modules/Database/Orm/Types/ObjectBinding";
import type { RepositoryKey } from "@voltis/modules/Database/Orm/Types/RepositoryKey";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import type { TrackedRead } from "@voltis/modules/Database/Orm/UnitOfWork/TrackedRead";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";

/**
 * A repository organised around an aggregate: it hands out aggregate
 * roots, mapped from the table's rows by `toDomain()` and back by
 * `toRow()`, with the parts they own, declared with `parts()`, loaded
 * with them and written with them by membership. Only an
 * `AggregateRoot` has a repository; its parts extend `Entity` and are
 * reached through it.
 *
 * Reads go to the write side of the connection unless pinned with
 * `.read`: an aggregate is loaded to be changed, and a lagging replica
 * could let a business rule pass on data already overtaken.
 *
 * It implements `AggregateRepositoryContract`, keyed by its table's
 * primary key: the finders and staging verbs a module's repository
 * contract extends, so its handlers depend on that contract rather
 * than on this class.
 *
 * ```ts
 * type OrderParts = { readonly lines: OrderLine[] };
 *
 * export class OrderRepository extends AggregateRepository<typeof orders, Order, OrderParts>
 * {
 *     protected readonly table = orders;
 *
 *     protected override readonly parts = parts(orders, {
 *         lines: ownsMany(orderLines, {
 *             via: orderLines.orderId,
 *             children: (order: Order) => order.getLines(),
 *             toDomain: (row) => OrderLine.reconstitute(row.id, Sku.reconstitute(row.sku), row.quantity),
 *             toRow: (line) => ({ sku: line.getSku().getValue(), quantity: line.getQuantity() }),
 *         }),
 *     });
 *
 *     protected toDomain(row: InferRow<typeof orders>, orderParts: OrderParts): Order
 *     {
 *         return Order.reconstitute(row.id, row.customerId, row.reference, row.status, orderParts.lines);
 *     }
 *
 *     protected toRow(order: Order): InferInsert<typeof orders>
 *     {
 *         return { customerId: order.getCustomerId(), status: order.getStatus(), reference: order.getReference() };
 *     }
 * }
 * ```
 */
export abstract class AggregateRepository<
    TableType extends AnyTable,
    RootType extends AggregateRoot<EntityKey>,
    PartsType = {}
>
    extends RepositoryCore<TableType, RootType, RootType>
    implements AggregateRepositoryContract<RootType, RepositoryKey<TableType>>
{
    public static override readonly displayName: string = "AggregateRepository";

    /**
     * The parts the root owns, declared with `parts()`, typed by the
     * third generic — the parts object `toDomain()` receives — so a
     * declaration that misses, adds or mistypes a part does not compile.
     * An aggregate without parts leaves out both the generic and this;
     * one whose generic names parts must declare them here, or
     * `toDomain()` receives none.
     */
    protected readonly parts: PartSet<TableType, RootType, PartsType> = PartSet.none();

    /**
     * The root built from its row and its loaded parts, through the
     * entity's `reconstitute()`, never `create()`: the row was accepted
     * when it was stored.
     */
    protected abstract toDomain(row: InferRow<TableType>, parts: PartsType): RootType;

    /**
     * The root's write shape: the columns it writes, by the property
     * names the table declares them under. Over a one-column key the
     * unit of work writes the entity's assigned id into the key column
     * itself, whatever the mapping returns there; the type still asks
     * for the key where the column has no default, and `getId()` gives
     * it. Over a composite key the mapping returns the key cells. Pure:
     * it runs when the root is loaded, for its snapshot, at every
     * commit, to compare with that snapshot, and when the request ends,
     * wherever the report of changes never staged runs.
     */
    protected abstract toRow(root: RootType): InferInsert<TableType>;

    /** The repository class, which keys what its roots and parts are tracked as. */
    protected override get persistenceMapping(): PersistenceMapping
    {
        // A pinned view reaches the repository's class through its
        // prototype, so every view tracks as the repository does.
        return this.constructor as unknown as AggregateRepositoryClass;
    }

    protected override get defaultReadSide(): ConnectionSide | null
    {
        return ConnectionSide.Write;
    }

    /**
     * Roots from their rows, with their parts: every part row the batch
     * of roots owns is read first, one query per declared part at every
     * level, each over the whole batch, then each root is built — or,
     * when the request already holds it, handed back as held, parts and
     * all.
     */
    protected override async hydrateRows(rows: readonly DatabaseRow[], read: TrackedRead): Promise<readonly RootType[]>
    {
        const loadedParts = await PartLoader.load(this.binding.ownedParts, rows, this.keyMatcher, this.connection);
        // Asked once every part row is back, so a read whose scope ended
        // while they were read tracks nothing.
        const state = read.liveStateFor(this.binding.table);

        return rows.map((row) => this.hydrateRow(row, state, () =>
            this.toDomain(
                row as InferRow<TableType>,
                // Built from the parts this repository declares, which the
                // third generic types.
                PartLoader.build(loadedParts, row, this.keyMatcher, state, this.repositoryName) as PartsType
            )
        ));
    }

    /**
     * How the unit of work reads and updates this repository's roots:
     *
     * - a root's write shape is what `toRow()` returns, plus its id when
     *   the table's key is one column;
     * - its key is its id, or, for a composite key, the key columns
     *   `toRow()` returns;
     * - a new root is refused when the database could not hand it a key,
     *   and an inserted root takes the key the database gave it;
     * - its parts are the ones declared with `parts()`, whose
     *   declarations are checked here.
     */
    protected override buildObjectBinding(): ObjectBinding
    {
        const entityPersistence = new EntityPersistence(
            this.table,
            this.keyMatcher,
            this.persistenceMapping,
            this.repositoryName,
            // The unit of work hands this repository's binding only its
            // own roots.
            (root) => this.toRow(root as RootType) as WriteShape
        );

        return {
            readWriteShape: (root) => entityPersistence.readWriteShape(root),
            readKey: (root) => entityPersistence.readKey(root),
            changedKeyColumns: (root, loadedKey) => entityPersistence.changedKeyColumns(root, loadedKey),
            requireInsertable: (root) => entityPersistence.requireInsertable(root),
            applyInsertedRow: (root, storedRow, plannedWriteShape) =>
                entityPersistence.applyInsertedRow(root, storedRow, plannedWriteShape),
            applyUpdatedRow: (root, writtenManagedValues, plannedWriteShape) =>
                entityPersistence.applyUpdatedRow(root, writtenManagedValues, plannedWriteShape),
            ownedParts: this.bindParts(),
        };
    }

    private bindParts(): readonly OwnedPartBinding[]
    {
        if (this.parts.isDeclaredFor(this.table) === false)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `its parts are declared for another table than its own: declare them with parts() over the ` +
                `repository's own table.`
            );
        }

        return PartBindings.bind(this.parts.declarations, this.table, {
            mapping: this.persistenceMapping,
            repositoryName: this.repositoryName,
        });
    }
}
