import { RelationIntegrityError } from "@voltis/modules/Database/Errors/RelationIntegrityError";
import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import { ColumnKeyEncoder } from "@voltis/modules/Database/Orm/Internal/ColumnKeyEncoder";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { StoredCellForm } from "@voltis/modules/Database/Orm/Internal/StoredCellForm";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationLoadContext } from "@voltis/modules/Database/Orm/Types/RelationLoadContext";
import type { RelationResolution } from "@voltis/modules/Database/Orm/Types/RelationResolution";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { RequestedRelation } from "@voltis/modules/Database/Orm/Types/RequestedRelation";
import type { ResolvedRelationKeys } from "@voltis/modules/Database/Orm/Types/ResolvedRelationKeys";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

type BelongsToKeys = Extract<ResolvedRelationKeys, { readonly kind: "belongs-to" }>;
type HasKeys = Extract<ResolvedRelationKeys, { readonly kind: "has-one" | "has-many" }>;
type BelongsToManyKeys = Extract<ResolvedRelationKeys, { readonly kind: "belongs-to-many" }>;

/**
 * A related row a load read: the row as the database stores it, whose
 * cells say where it is placed, and the object attached for it — inside
 * a request scope the request's own object for the row, with any edits
 * the request has made to it, and outside one the stored row itself.
 */
type LoadedRelatedRow = {
    readonly storedRow: DatabaseRow;
    readonly attachedRow: object;
};

/** A related row a pivot links, with its place in the related table's key order. */
type LinkedRow = LoadedRelatedRow & {
    readonly position: number;
};

/**
 * A row a relation is loaded onto, with the row its keys are read off:
 * a row the load starts from is its own key row, unsaved edits
 * included, and a related row the load read has the row the database
 * returned for it, so the relations nested under it ask with the keys
 * it is stored under.
 */
type OwnerRow = {
    readonly row: object;
    readonly keyRow: object;
};

/** How a select of related rows is narrowed and ordered. */
type RelatedRowsSelection = {
    /**
     * Whether retired rows load too, on a related table with the
     * `softDeletes` option.
     */
    readonly includesRetiredRows: boolean;

    /** Whether the rows come back ordered by the related table's primary key. */
    readonly isOrderedByKey: boolean;
};

/**
 * Loads requested relations onto the rows a repository read, one query
 * per relation per level for every row at once — up to two for a
 * `belongsToMany()`, its pivot and then the rows the pivot links, and
 * none where no row holds a key to match — the related rows
 * selected by key with `= any(...)`, never a JOIN or a query per row —
 * then the relations nested under each, onto the rows just loaded.
 * Each loaded relation fills its property on every row, replacing what
 * it held: a list for a `hasMany()` / `belongsToMany()`, ordered by the
 * related table's primary key, and one row or `null` otherwise.
 *
 * - Keys are matched under the referenced column's SQL type, so JSON
 *   primitives stay distinct and equivalent integer spellings meet.
 * - A related row is placed by the cells the database stores for it —
 *   read off the row the load's select returned, never off the object
 *   attached for it — so an unsaved edit to a key the load matches it
 *   by (its foreign key, its primary key, or the column a foreign key
 *   references) moves it nowhere: it is attached where its stored row
 *   belongs. The relations nested under it ask with those stored cells
 *   too, so every level below the first is read as the database stores
 *   it. The rows the load starts from — a read's own rows, or those
 *   handed to `load()` — are read as they are, unsaved edits included:
 *   the keys they hold say which related rows the first level asks for.
 * - Inside a request scope the related rows are tracked as their
 *   table's rows: a row reached by two paths is one object, and the
 *   request's own object for a row it already holds is the one
 *   attached, with any edits the request has made to it. Outside any
 *   scope they are attached untracked.
 * - A related table with the `softDeletes` option has its retired rows
 *   left out, through every kind of relation, unless the handle asked
 *   for them with `withTrashed()`: a `belongsTo()` whose key holds a
 *   retired row loads `null`. A pivot's retired rows link nothing.
 * - A `belongsTo()` whose key points at no row at all — not even a
 *   retired one — is refused with `RelationIntegrityError`, unless the
 *   relation is narrowed; a `hasOne()` that finds several rows for one
 *   row is refused with `RepositoryDefinitionError`.
 *
 * It runs only between reads, never while a cursor is open: the
 * repository loads relations once a read's rows are back.
 */
export class RelationLoader
{
    public static readonly displayName: string = "RelationLoader";

    private readonly context: RelationLoadContext;

    public constructor(context: RelationLoadContext)
    {
        this.context = context;
    }

    /**
     * Loads `requested` onto every row in `owners`, each relation and then
     * the relations under it. An owner the request tracks is read
     * through `storedCellsOf()`, so a cell it holds as loaded is matched
     * as its row stores it.
     */
    public async load(owners: readonly object[], requested: readonly RequestedRelation[]): Promise<void>
    {
        const state = this.context.read.liveState();

        await this.loadOnto(
            [...new Set(owners)].map((owner) => ({ row: owner, keyRow: state?.storedCellsOf(owner) ?? owner })),
            requested
        );
    }

    /**
     * Loads `requested` onto `owners`, which hold each row once, and then
     * the relations under each onto the related rows just loaded, their
     * keys read off the rows the database returned for them.
     */
    private async loadOnto(owners: readonly OwnerRow[], requested: readonly RequestedRelation[]): Promise<void>
    {
        for (const requestedRelation of requested)
        {
            const loadedRows = await this.loadRelation(owners, requestedRelation);

            if (requestedRelation.nested.length > 0 && loadedRows.length > 0)
            {
                await this.loadOnto(
                    loadedRows.map((loadedRow) => ({ row: loadedRow.attachedRow, keyRow: loadedRow.storedRow })),
                    requestedRelation.nested
                );
            }
        }
    }

    /**
     * Loads one relation onto every owner, handing back the distinct
     * related rows attached, each with its stored row.
     */
    private async loadRelation(owners: readonly OwnerRow[], requested: RequestedRelation): Promise<readonly LoadedRelatedRow[]>
    {
        const resolution = requested.node.resolve(this.context.repositoryName);
        const keys = resolution.keys;

        switch (keys.kind)
        {
            case "belongs-to":
                return await this.loadBelongsTo(owners, requested, resolution, keys);
            case "has-one":
            case "has-many":
                return await this.loadHas(owners, requested, resolution, keys);
            case "belongs-to-many":
                return await this.loadBelongsToMany(owners, requested, resolution, keys);
        }
    }

    /**
     * Each owner's key cell selects the related row whose referenced
     * column holds it in the database. A null key cell leaves the
     * relation `null`, and points at no row when the column is NOT NULL.
     * A key whose row is retired leaves it `null` too, unless the handle
     * asked for retired rows. Any other key that finds no row points at
     * no row, an integrity failure unless the relation is narrowed, since
     * a narrowed relation's row need not match.
     *
     * Retired rows are read in the same statement as live ones and set
     * aside here, untracked, rather than left out in SQL, so a retired
     * row is told apart from a missing one against one snapshot, with no
     * second query.
     */
    private async loadBelongsTo(
        owners: readonly OwnerRow[],
        requested: RequestedRelation,
        resolution: RelationResolution,
        keys: BelongsToKeys
    ): Promise<readonly LoadedRelatedRow[]>
    {
        const target = requested.node.relation.target;
        const keySqlType = target.$definition.column(keys.targetColumn).definition.sqlType;
        const readRows = await this.selectRelatedRows(
            requested,
            resolution,
            keys.targetColumn,
            RelationLoader.distinctCells(owners.map((owner) => owner.keyRow), keys.ownerColumn, keySqlType),
            { includesRetiredRows: true, isOrderedByKey: false }
        );
        const hiddenRetiredRows = new Set(
            requested.includesRetiredRows ? [] : readRows.filter((readRow) => RelationLoader.isRetired(target, readRow))
        );
        const relatedRows = this.trackRelatedRows(resolution, readRows.filter((readRow) => hiddenRetiredRows.has(readRow) === false));
        const relatedRowsByKey = RelationLoader.indexByCell(relatedRows, (relatedRow) => relatedRow.storedRow, keys.targetColumn, keySqlType);
        const hiddenRowsByKey = RelationLoader.indexByCell([...hiddenRetiredRows], (hiddenRow) => hiddenRow, keys.targetColumn, keySqlType);
        const attachedEntries = new Map<object, LoadedRelatedRow>();

        for (const owner of owners)
        {
            const keyCell = RelationLoader.keyCellOf(owner.keyRow, keys.ownerColumn, keySqlType);
            const normalisedKey = keyCell === null ? null : ColumnKeyEncoder.normalise(keyCell, keySqlType);
            const relatedEntry = normalisedKey === null ? null : relatedRowsByKey.get(normalisedKey) ?? null;
            const pointsAtNoRow = normalisedKey === null
                ? keys.isNullable === false
                : relatedEntry === null && hiddenRowsByKey.has(normalisedKey) === false;

            if (pointsAtNoRow && requested.narrowing === null)
            {
                throw new RelationIntegrityError(
                    requested.node.path,
                    RelationLoader.tableName(requested.node.ownerTable),
                    RelationLoader.tableName(target)
                );
            }

            if (relatedEntry !== null)
            {
                attachedEntries.set(relatedEntry.attachedRow, relatedEntry);
            }

            RelationLoader.attach(owner.row, requested, relatedEntry?.attachedRow ?? null);
        }

        return [...attachedEntries.values()];
    }

    /**
     * Each owner's referenced cell selects the related rows whose foreign
     * key holds it in the database: all of them for a `hasMany()`, and
     * one or none for a `hasOne()`.
     */
    private async loadHas(
        owners: readonly OwnerRow[],
        requested: RequestedRelation,
        resolution: RelationResolution,
        keys: HasKeys
    ): Promise<readonly LoadedRelatedRow[]>
    {
        const keySqlType = requested.node.ownerTable.$definition.column(keys.ownerColumn).definition.sqlType;
        const keyCells = RelationLoader.distinctCells(owners.map((owner) => owner.keyRow), keys.ownerColumn, keySqlType);
        const relatedRows = this.trackRelatedRows(resolution, await this.selectRelatedRows(requested, resolution, keys.targetColumn, keyCells, {
            includesRetiredRows: requested.includesRetiredRows,
            isOrderedByKey: true,
        }));
        const relatedRowsByKey = RelationLoader.groupByStoredCell(relatedRows, keys.targetColumn, keySqlType);

        for (const owner of owners)
        {
            const keyCell = RelationLoader.keyCellOf(owner.keyRow, keys.ownerColumn, keySqlType);
            const ownerRelatedRows = keyCell === null ? [] : relatedRowsByKey.get(ColumnKeyEncoder.normalise(keyCell, keySqlType)) ?? [];

            if (keys.kind === "has-many")
            {
                RelationLoader.attach(owner.row, requested, [...ownerRelatedRows]);
                continue;
            }

            const [onlyRelatedRow, ...laterRelatedRows] = ownerRelatedRows;

            if (laterRelatedRows.length > 0)
            {
                throw new RepositoryDefinitionError(
                    this.context.repositoryName,
                    `the relation '${requested.node.path}' is declared with hasOne(), but a row of ` +
                    `'${RelationLoader.tableName(requested.node.ownerTable)}' has several rows in ` +
                    `'${RelationLoader.tableName(requested.node.relation.target)}'. Declare it with hasMany(), or give ` +
                    `the foreign key a unique constraint, so each row has at most one.`
                );
            }

            RelationLoader.attach(owner.row, requested, onlyRelatedRow ?? null);
        }

        return relatedRows;
    }

    /**
     * Each owner's referenced cell selects its pivot rows — plain rows
     * read from the database, never a pivot row the request holds — and
     * their other key the related rows, matched against the column each
     * related row stores. A pivot row whose related row did not load —
     * retired, outside the narrowing, or gone — links nothing.
     */
    private async loadBelongsToMany(
        owners: readonly OwnerRow[],
        requested: RequestedRelation,
        resolution: RelationResolution,
        keys: BelongsToManyKeys
    ): Promise<readonly LoadedRelatedRow[]>
    {
        const ownerSqlType = requested.node.ownerTable.$definition.column(keys.ownerColumn).definition.sqlType;
        const targetSqlType = requested.node.relation.target.$definition.column(keys.targetColumn).definition.sqlType;
        const ownerKeyCells = RelationLoader.distinctCells(owners.map((owner) => owner.keyRow), keys.ownerColumn, ownerSqlType);
        const pivotRows = ownerKeyCells.length === 0
            ? []
            : await this.selectFrom(keys.pivot).where(RelationLoader.columnOf(keys.pivot, keys.pivotOwnerColumn).in(ownerKeyCells)).get();
        const relatedRows = this.trackRelatedRows(resolution, await this.selectRelatedRows(
            requested,
            resolution,
            keys.targetColumn,
            RelationLoader.distinctCells(pivotRows, keys.pivotTargetColumn, targetSqlType),
            { includesRetiredRows: requested.includesRetiredRows, isOrderedByKey: true }
        ));

        // Each related row keeps its place in the related table's key
        // order, which every owner's list follows.
        const relatedEntriesByKey = RelationLoader.indexByCell(
            relatedRows.map((relatedRow, position) => ({ ...relatedRow, position: position })),
            (entry) => entry.storedRow,
            keys.targetColumn,
            targetSqlType
        );
        const linkedEntriesByOwnerKey = new Map<string, Map<object, LinkedRow>>();

        for (const pivotRow of pivotRows)
        {
            const ownerKeyCell = RelationLoader.keyCellOf(pivotRow, keys.pivotOwnerColumn, ownerSqlType);
            const relatedKeyCell = RelationLoader.keyCellOf(pivotRow, keys.pivotTargetColumn, targetSqlType);
            const linkedEntry = relatedKeyCell === null
                ? undefined
                : relatedEntriesByKey.get(ColumnKeyEncoder.normalise(relatedKeyCell, targetSqlType));

            if (ownerKeyCell === null || linkedEntry === undefined)
            {
                continue;
            }

            const normalisedOwnerKey = ColumnKeyEncoder.normalise(ownerKeyCell, ownerSqlType);
            const linkedEntries = linkedEntriesByOwnerKey.get(normalisedOwnerKey) ?? new Map<object, LinkedRow>();

            // Keyed by the row, so a related row two pivot rows link is
            // listed once.
            linkedEntries.set(linkedEntry.attachedRow, linkedEntry);
            linkedEntriesByOwnerKey.set(normalisedOwnerKey, linkedEntries);
        }

        for (const owner of owners)
        {
            const ownerKeyCell = RelationLoader.keyCellOf(owner.keyRow, keys.ownerColumn, ownerSqlType);
            const linkedEntries = ownerKeyCell === null
                ? undefined
                : linkedEntriesByOwnerKey.get(ColumnKeyEncoder.normalise(ownerKeyCell, ownerSqlType));
            const orderedEntries = [...(linkedEntries?.values() ?? [])].toSorted((first, second) => first.position - second.position);

            RelationLoader.attach(owner.row, requested, orderedEntries.map((entry) => entry.attachedRow));
        }

        return relatedRows;
    }

    /**
     * The related rows whose `matchColumn` holds one of `keyCells`, with
     * the relation's narrowing, untracked. No query runs for no keys.
     */
    private async selectRelatedRows(
        requested: RequestedRelation,
        resolution: RelationResolution,
        matchColumn: string,
        keyCells: readonly DatabaseValue[],
        selection: RelatedRowsSelection
    ): Promise<readonly DatabaseRow[]>
    {
        if (keyCells.length === 0)
        {
            return [];
        }

        const target = requested.node.relation.target;
        let statement = this.selectFrom(target).where(RelationLoader.columnOf(target, matchColumn).in(keyCells));

        for (const condition of requested.narrowing?.conditions ?? [])
        {
            statement = statement.where(condition);
        }

        if (selection.includesRetiredRows)
        {
            statement = statement.withTrashed();
        }

        if (selection.isOrderedByKey)
        {
            statement = statement.orderBy(...resolution.targetKeyMatcher.orderByKey());
        }

        return await statement.get();
    }

    /**
     * `rows`, read from the related table, each with the object attached
     * for it: inside a request scope the row tracked as that table's
     * row — the request's own object for it, which may carry unsaved
     * edits when the request already held one — and outside one the row
     * itself. The row is kept beside that object, since what it stores,
     * not what the object holds now, says where the load places it. A
     * row with no value in a key column is refused either way, as a
     * repository's own read refuses one.
     */
    private trackRelatedRows(resolution: RelationResolution, rows: readonly DatabaseRow[]): readonly LoadedRelatedRow[]
    {
        // Asked once the rows are back, so a load that outlives its
        // request is refused rather than tracked into an ended scope.
        const state = this.context.read.liveStateFor(resolution.targetBinding.table);
        const keyedRows = rows.map((row) => ({ row: row, key: resolution.targetKeyMatcher.requireStoredRowKey(row) }));

        if (state === null)
        {
            return rows.map((row) => ({ storedRow: row, attachedRow: row }));
        }

        return keyedRows.map(({ row, key }) => ({
            storedRow: row,
            attachedRow: state.trackLoaded(resolution.targetBinding, key, row, () => row),
        }));
    }

    /**
     * A select over a related or pivot table, on that table's own
     * connection, on the side the repository reads from. Typed over plain
     * rows, as the repository's own selects are.
     */
    private selectFrom(table: AnyTable): SelectQueryBuilder<RepositoryQueryState>
    {
        return this.context.connectionFor(table).from(table) as unknown as SelectQueryBuilder<RepositoryQueryState>;
    }

    /**
     * Fills a loaded relation's property on a row, replacing what it
     * held. Defined rather than assigned, so the property is always the
     * row's own.
     */
    private static attach(owner: object, requested: RequestedRelation, value: object | readonly object[] | null): void
    {
        Object.defineProperty(owner, requested.node.name, 
        { 
            value: value, 
            writable: true, 
            enumerable: true, 
            configurable: true 
        });
    }

    /**
     * The distinct non-null cells `columnPropertyName` holds across
     * `rows`, compared under the referenced column's SQL type.
     */
    private static distinctCells(rows: readonly object[], columnPropertyName: string, sqlType: string): readonly DatabaseValue[]
    {
        const cellsByKey = new Map<string, DatabaseValue>();

        for (const row of rows)
        {
            const cell = RelationLoader.keyCellOf(row, columnPropertyName, sqlType);
            const normalisedKey = cell === null ? null : ColumnKeyEncoder.normalise(cell, sqlType);

            if (normalisedKey !== null && cellsByKey.has(normalisedKey) === false)
            {
                cellsByKey.set(normalisedKey, cell);
            }
        }

        return [...cellsByKey.values()];
    }

    /**
     * Builds a lookup table from a key value to the row that holds it,
     * so the loader can find a related row by key instead of searching
     * the whole list. A `belongsTo()` uses it to find each owner's
     * related row; a `belongsToMany()` to find the row each pivot row
     * links to.
     *
     * Each entry is stored under the value its stored row holds in
     * `columnPropertyName`, encoded under the referenced column's SQL
     * type, so only equivalent keys share an entry.
     * A row with no value there is left out, and when two rows hold the
     * same value, the first is kept. An entry is a stored row, or
     * something that carries one; `storedRowOf` says which row an entry
     * holds, as the database returned it, so a held object's unsaved
     * edit never decides where its entry is found.
     */
    private static indexByCell<EntryType>(
        entries: readonly EntryType[],
        storedRowOf: (entry: EntryType) => object,
        columnPropertyName: string,
        sqlType: string
    ): ReadonlyMap<string, EntryType>
    {
        const entriesByKey = new Map<string, EntryType>();

        for (const entry of entries)
        {
            const cell = RelationLoader.keyCellOf(storedRowOf(entry), columnPropertyName, sqlType);
            const normalisedKey = cell === null ? null : ColumnKeyEncoder.normalise(cell, sqlType);

            if (normalisedKey !== null && entriesByKey.has(normalisedKey) === false)
            {
                entriesByKey.set(normalisedKey, entry);
            }
        }

        return entriesByKey;
    }

    /**
     * The object attached for each related row, grouped by the cell its
     * stored row holds in `columnPropertyName`, under the referenced
     * column's SQL type, in the order the rows were read. A row whose stored
     * cell is null is in no group.
     */
    private static groupByStoredCell(
        relatedRows: readonly LoadedRelatedRow[],
        columnPropertyName: string,
        sqlType: string
    ): ReadonlyMap<string, readonly object[]>
    {
        const rowsByKey = new Map<string, object[]>();

        for (const { storedRow, attachedRow } of relatedRows)
        {
            const cell = RelationLoader.keyCellOf(storedRow, columnPropertyName, sqlType);

            if (cell !== null)
            {
                const normalisedKey = ColumnKeyEncoder.normalise(cell, sqlType);
                rowsByKey.set(normalisedKey, [...(rowsByKey.get(normalisedKey) ?? []), attachedRow]);
            }
        }

        return rowsByKey;
    }

    /**
     * Whether `row`, read from `table`, is retired: the table has the
     * `softDeletes` option and the row's soft-delete column holds a value.
     */
    private static isRetired(table: AnyTable, row: object): boolean
    {
        const softDeleteColumn = table.$definition.softDeleteColumn;

        return softDeleteColumn !== null && RelationLoader.cellOf(row, softDeleteColumn) !== null;
    }

    /**
     * A row's key cell as the server stores it, which a key is compared
     * and bound by: a cell the driver could not decode whole is in its
     * exact form (`StoredCellForm`), since what the decoded cell holds
     * names another value.
     */
    private static keyCellOf(row: object, columnPropertyName: string, sqlType: string): DatabaseValue
    {
        const cell = RelationLoader.cellOf(row, columnPropertyName);

        return StoredCellForm.exactFormOf(cell, sqlType) ?? cell;
    }

    /** A row's cell, with an absent one read as `null`. */
    private static cellOf(row: object, columnPropertyName: string): DatabaseValue
    {
        return (Reflect.get(row, columnPropertyName) as DatabaseValue | undefined) ?? null;
    }

    private static columnOf(table: AnyTable, columnPropertyName: string): Expression<DatabaseValue, string, boolean>
    {
        // A table reference carries one column object per declared
        // property, and the resolved keys name declared properties.
        return Reflect.get(table, columnPropertyName) as Expression<DatabaseValue, string, boolean>;
    }

    private static tableName(table: AnyTable): string
    {
        return PersistedSubject.tableNameOf(table.$definition);
    }
}
