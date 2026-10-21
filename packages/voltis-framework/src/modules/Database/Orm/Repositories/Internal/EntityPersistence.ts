import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { AppliedStoredValues } from "@voltis/modules/Database/Orm/Types/AppliedStoredValues";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";
import type { RecordedKey } from "@voltis/modules/Database/Orm/Types/RecordedKey";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { ResolvedColumn } from "@voltis/modules/Database/Schema/Types/ResolvedColumn";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";

/**
 * Which column holds an entity's own id: the one column of a one-column
 * primary key, or none for a composite key, whose cells the entity's
 * mapping returns.
 */
type IdColumn =
    | { readonly kind: "single"; readonly propertyName: string }
    | { readonly kind: "composite" };

/**
 * Where an object's own id stands: assigned, with the id; pending until
 * the database gives its row a key; or no id at all, for an object that
 * does not extend `Entity`.
 */
type ObjectIdentity =
    | { readonly state: "assigned"; readonly id: EntityKey }
    | { readonly state: "pending" }
    | { readonly state: "none" };

/**
 * How an aggregate repository reads one kind of entity — its root, or
 * one of its parts — for the unit of work, and brings it up to date
 * after its INSERT.
 *
 * - Its write shape is what its mapping (`toRow()`) returns, with its id
 *   in the key column of a one-column key. A mapping that returns a
 *   property its table does not declare is refused whenever the unit
 *   of work reads the shape: when a loaded entity is tracked, and at
 *   every commit that plans it. So a misspelt column fails on the
 *   mapping's first use, rather than only when its value changes.
 * - Its key is its id for a one-column key, or, for a composite key, the
 *   key cells its mapping returns.
 * - A new entity whose id is pending is inserted without one, and takes
 *   the id the database gives its row: a generated key, or a key
 *   column's default.
 */
export class EntityPersistence
{
    public static readonly displayName: string = "EntityPersistence";

    /**
     * The key column types whose cells the driver hands back as a string or
     * a number, which an entity's id can hold.
     */
    private static readonly ENTITY_KEY_SQL_TYPES: ReadonlySet<string> = new Set([
        "int2", "int4", "int8", "serial", "bigserial", "uuid", "text", "varchar", "citext",
    ]);

    private readonly table: AnyTable;
    private readonly keyMatcher: PrimaryKeyMatcher;
    private readonly mapping: PersistenceMapping;
    private readonly repositoryName: string;
    private readonly mappedWriteShapeOf: (entity: object) => WriteShape;
    private readonly idColumn: IdColumn;
    private readonly declaredPropertyNames: ReadonlySet<string>;

    public constructor(
        table: AnyTable,
        keyMatcher: PrimaryKeyMatcher,
        mapping: PersistenceMapping,
        repositoryName: string,
        mappedWriteShapeOf: (entity: object) => WriteShape
    )
    {
        const [onlyKeyPropertyName, ...laterKeyPropertyNames] = keyMatcher.keyPropertyNames;

        this.table = table;
        this.keyMatcher = keyMatcher;
        this.mapping = mapping;
        this.repositoryName = repositoryName;
        this.mappedWriteShapeOf = mappedWriteShapeOf;
        this.idColumn = onlyKeyPropertyName !== undefined && laterKeyPropertyNames.length === 0
            ? { kind: "single", propertyName: onlyKeyPropertyName }
            : { kind: "composite" };
        this.declaredPropertyNames = new Set(table.$definition.columns.map((column) => column.propertyName));
    }

    /** What the entity's mapping returns, with its id in a one-column key. */
    public readWriteShape(entity: object): WriteShape
    {
        const writeShape: Record<string, DatabaseValue> = { ...this.declaredMappedWriteShape(entity) };
        const identity = this.identityOf(entity);

        if (this.idColumn.kind === "single" && identity.state === "assigned")
        {
            writeShape[this.idColumn.propertyName] = identity.id;
        }

        return writeShape;
    }

    /**
     * The entity's key: its id for a one-column key — none while the id
     * is pending — or the key cells its mapping returns for a composite
     * key.
     */
    public readKey(entity: object): RecordedKey | null
    {
        const identity = this.identityOf(entity);

        if (this.idColumn.kind === "single" && identity.state !== "none")
        {
            return identity.state === "assigned"
                ? this.keyMatcher.readKey({ [this.idColumn.propertyName]: identity.id })
                : null;
        }

        return this.keyMatcher.readKey(this.declaredMappedWriteShape(entity));
    }

    /** The key columns whose value the entity no longer holds as loaded. */
    public changedKeyColumns(entity: object, loadedKey: RecordedKey): readonly string[]
    {
        return this.keyMatcher.changedKeyColumns(this.readWriteShape(entity), loadedKey);
    }

    /**
     * Refuses, before any SQL, a new entity whose key the database would
     * have to supply but cannot hand to it: an object without the
     * identity protocol on a table whose key the database generates, and
     * an entity whose id is pending over a composite key, over a key
     * column whose cells are neither strings nor numbers, or over a key
     * column the database does not fill — neither generated nor given a
     * default.
     */
    public requireInsertable(entity: object): void
    {
        const identity = this.identityOf(entity);

        if (identity.state === "none")
        {
            if (this.keyMatcher.isDatabaseGenerated)
            {
                throw new RepositoryDefinitionError(
                    this.repositoryName,
                    `${this.describe(entity)} is new, and the database generates its key, but it does not extend ` +
                    `Entity, whose identity protocol is how an inserted object takes the key the database gave it. ` +
                    `Make it an Entity.`
                );
            }

            return;
        }

        if (identity.state === "assigned")
        {
            return;
        }

        if (this.idColumn.kind === "composite")
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `${this.describe(entity)} is new with a pending id, but its table has a composite primary key, ` +
                `which the database cannot hand back as one id. Over a composite key, assign the entity's id when ` +
                `it is created and return its key cells from its mapping, or give the table a one-column key.`
            );
        }

        const idPropertyName = this.idColumn.propertyName;
        const idColumn = this.table.$definition.columns.find((column) => column.propertyName === idPropertyName);

        if (idColumn === undefined || EntityPersistence.holdsEntityKeys(idColumn.definition) === false)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `${this.describe(entity)} is new with a pending id, but its key column '${idPropertyName}' ` +
                `is not read as a string or a number, which is what an entity's id holds. Key the table by an ` +
                `integer, uuid or text column, read as a number or a string.`
            );
        }

        if (idColumn.definition.isFilledByDatabase === false)
        {
            throw new RepositoryDefinitionError(
                this.repositoryName,
                `${this.describe(entity)} is new with a pending id, but the database does not fill its key column ` +
                `'${idPropertyName}': it is neither generated nor given a default, so the row would have ` +
                `no key. Assign the entity's id when it is created, or give the key column a default.`
            );
        }
    }

    /**
     * After the entity's INSERT: a pending id takes the key the database
     * gave the row, and the undo returns it to pending. The snapshot is
     * what was written, with that key: an aggregate's entities are the
     * source of their own values, so a value a trigger changed is kept
     * until the entity changes it.
     */
    public applyInsertedRow(entity: object, storedRow: DatabaseRow, plannedWriteShape: WriteShape): AppliedStoredValues
    {
        const storedWriteShape: Record<string, DatabaseValue> = { ...plannedWriteShape };

        for (const keyPropertyName of this.keyMatcher.keyPropertyNames)
        {
            storedWriteShape[keyPropertyName] = storedRow[keyPropertyName] as DatabaseValue;
        }

        if (
            this.idColumn.kind === "single"
            && DomainBridge.carriesIdentityProtocol(entity)
            && DomainBridge.identityOf(entity).state === "pending"
        )
        {
            // requireInsertable() let a pending id through only over a key
            // column the driver reads as a string or a number.
            DomainBridge.assignIdentity(entity, storedRow[this.idColumn.propertyName] as EntityKey);

            return {
                undo: () =>
                {
                    DomainBridge.clearIdentity(entity);
                },
                storedWriteShape: storedWriteShape,
            };
        }

        // The INSERT changed nothing on the object: its id was already
        // assigned, its key is composite, or it is not an Entity and its
        // key came from its own values. A rollback has nothing to put
        // back, so its undo does nothing.
        return {
            undo: () => undefined,
            storedWriteShape: storedWriteShape,
        };
    }

    /**
     * After the entity's UPDATE: an entity is the source of its own
     * values, so it takes none of the values the commit wrote itself — a
     * stamped time, the soft-delete column — and its snapshot is what its
     * mapping returned when the UPDATE was planned. Nothing changes on the
     * object, so the undo does nothing.
     */
    public applyUpdatedRow(_entity: object, _writtenManagedValues: WriteShape, plannedWriteShape: WriteShape): AppliedStoredValues
    {
        return {
            undo: () => undefined,
            storedWriteShape: plannedWriteShape,
        };
    }

    /**
     * What the entity's mapping returns, refused when it holds a property
     * the table does not declare as a column. Such a property would
     * otherwise ride along unseen while its value stayed the same, and
     * fail only when an INSERT or a changed value sent it. The refusal
     * names the property, which is code, never a value.
     */
    private declaredMappedWriteShape(entity: object): WriteShape
    {
        const mappedWriteShape = this.mappedWriteShapeOf(entity);

        for (const propertyName of Object.keys(mappedWriteShape))
        {
            if (this.declaredPropertyNames.has(propertyName) === false)
            {
                throw new RepositoryDefinitionError(
                    this.repositoryName,
                    `the mapping of ${this.describe(entity)} returns '${propertyName}', which its table does not ` +
                    `declare as a column. Return only the table's declared columns from toRow(), by the property ` +
                    `names the table declares them under.`
                );
            }
        }

        return mappedWriteShape;
    }

    private identityOf(entity: object): ObjectIdentity
    {
        if (DomainBridge.carriesIdentityProtocol(entity) === false)
        {
            return { state: "none" };
        }

        return DomainBridge.identityOf(entity);
    }

    /** Whether the driver hands the column's cells back as a string or a number. */
    private static holdsEntityKeys(column: ResolvedColumn["definition"]): boolean
    {
        return EntityPersistence.ENTITY_KEY_SQL_TYPES.has(column.sqlType) && column.declaredDecode !== DeclaredDecode.BigInt;
    }

    /**
     * How this class's refusals name the entity: by its class and table,
     * as "an entity of class 'Order' (table 'orders')", never by its id
     * or any other value it holds.
     */
    private describe(entity: object): string
    {
        return PersistedSubject.describe(
            PersistedSubject.tableNameOf(this.table.$definition),
            PersistedSubject.entityNameOf(entity, this.mapping)
        );
    }
}
