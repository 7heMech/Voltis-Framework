import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { OwnedPartBinding } from "@voltis/modules/Database/Orm/Types/OwnedPartBinding";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * One part's rows for a batch of owners, grouped by the normalised owner
 * key each row points at, with the rows of the part's own parts.
 */
type LoadedPartRows = {
    readonly partBinding: OwnedPartBinding;
    readonly rowsByOwnerKey: ReadonlyMap<string, readonly DatabaseRow[]>;
    readonly nestedParts: readonly LoadedPartRows[];
};

/** What one owner's parts are handed to its `toDomain()` as, by part name. */
type BuiltParts = { readonly [partName: string]: readonly object[] | object | null };

/**
 * Loads an aggregate's parts with its root: one query per part, and per
 * level of nested parts, each over every owner in the batch, ordered by
 * the part's key. Then builds each owner's parts bottom up — a part's
 * own parts before the part — and, inside a request scope, tracks each,
 * so a part the scope already holds comes back as that object.
 */
export class PartLoader
{
    public static readonly displayName: string = "PartLoader";

    /** Every part row a batch of owners owns, read on `connection`. */
    public static async load(
        partBindings: readonly OwnedPartBinding[],
        ownerRows: readonly DatabaseRow[],
        ownerKeyMatcher: PrimaryKeyMatcher,
        connection: DatabaseConnection
    ): Promise<readonly LoadedPartRows[]>
    {
        const loadedParts: LoadedPartRows[] = [];

        for (const partBinding of partBindings)
        {
            const ownerKeyValues = ownerRows.flatMap((ownerRow) =>
            {
                const ownerKeyValue = ownerRow[partBinding.ownerKeyPropertyName] as DatabaseValue | undefined;

                return ownerKeyValue === undefined || ownerKeyValue === null ? [] : [ownerKeyValue];
            });

            const partRows = ownerKeyValues.length === 0
                ? []
                : await PartLoader.selectPartRows(partBinding, ownerKeyValues, connection);
                
            const rowsByOwnerKey = new Map<string, DatabaseRow[]>();

            for (const partRow of partRows)
            {
                const ownerKey = ownerKeyMatcher.readStoredKey({ [partBinding.ownerKeyPropertyName]: partRow[partBinding.viaPropertyName] });

                // The via column is NOT NULL, so every part row points at
                // an owner.
                if (ownerKey === null)
                {
                    continue;
                }

                const ownerPartRows = rowsByOwnerKey.get(ownerKey.normalised);

                if (ownerPartRows === undefined)
                {
                    rowsByOwnerKey.set(ownerKey.normalised, [partRow]);
                }
                else
                {
                    ownerPartRows.push(partRow);
                }
            }

            loadedParts.push({
                partBinding: partBinding,
                rowsByOwnerKey: rowsByOwnerKey,
                nestedParts: await PartLoader.load(partBinding.binding.ownedParts, partRows, partBinding.keyMatcher, connection),
            });
        }

        return loadedParts;
    }

    /**
     * The parts one owner row owns, by part name: an array for
     * `ownsMany()`, one part or `null` for `ownsOne()`. Tracked by `state`
     * when there is one.
     */
    public static build(
        loadedParts: readonly LoadedPartRows[],
        ownerRow: DatabaseRow,
        ownerKeyMatcher: PrimaryKeyMatcher,
        state: UnitOfWorkState | null,
        repositoryName: string
    ): BuiltParts
    {
        const ownerKey = ownerKeyMatcher.requireStoredRowKey(ownerRow);
        const builtParts: Record<string, readonly object[] | object | null> = {};

        for (const loadedPart of loadedParts)
        {
            const partBinding = loadedPart.partBinding;
            const partObjects = (loadedPart.rowsByOwnerKey.get(ownerKey.normalised) ?? []).map((partRow) =>
                PartLoader.partFor(loadedPart, partRow, state, repositoryName)
            );

            builtParts[partBinding.name] = PartLoader.asDeclared(partBinding, partObjects, repositoryName);
        }

        return builtParts;
    }

    /**
     * One part row's object: built from the row and its own parts, or,
     * inside a scope, the object the scope already holds for its key.
     * Its own parts are built only when the part itself is.
     */
    private static partFor(
        loadedPart: LoadedPartRows,
        partRow: DatabaseRow,
        state: UnitOfWorkState | null,
        repositoryName: string
    ): object
    {
        const partBinding = loadedPart.partBinding;

        // A function, not the built part, so building can be skipped when
        // the request already holds an object for this row.
        const buildPart = (): object => partBinding.part.hydrate(
            partRow,
            PartLoader.build(loadedPart.nestedParts, partRow, partBinding.keyMatcher, state, repositoryName)
        );

        // `state` is null when the read runs outside any request scope,
        // where nothing is tracked, so the part is built from its row
        // every time. Inside a scope, the object the request already holds
        // for this row's key is handed back instead, and a part is built,
        // then tracked, only for a row the request holds nothing for.
        if (state === null)
        {
            return buildPart();
        }

        return state.trackLoaded(partBinding.binding, partBinding.keyMatcher.requireStoredRowKey(partRow), partRow, buildPart);
    }

    /**
     * The part as its declaration holds it: the list for `ownsMany()`, and
     * for `ownsOne()` its one part, or `null` for none. An `ownsOne()`
     * part with several rows for one owner is refused: the declaration
     * cannot hold them.
     */
    private static asDeclared(
        partBinding: OwnedPartBinding,
        partObjects: readonly object[],
        repositoryName: string
    ): readonly object[] | object | null
    {
        if (partBinding.part.cardinality === "many")
        {
            return partObjects;
        }

        const [onlyPart, ...laterParts] = partObjects;

        if (laterParts.length > 0)
        {
            throw new RepositoryDefinitionError(
                repositoryName,
                `the part '${partBinding.name}' is declared with ownsOne(), but one owner has ${partObjects.length} ` +
                `rows in table '${PersistedSubject.tableNameOf(partBinding.binding.table)}'. Declare it with ` +
                `ownsMany(), or give its via column '${partBinding.viaPropertyName}' a unique constraint.`
            );
        }

        return onlyPart ?? null;
    }

    /** One part's rows for these owner keys, ordered by the part's key. */
    private static async selectPartRows(
        partBinding: OwnedPartBinding,
        ownerKeyValues: readonly DatabaseValue[],
        connection: DatabaseConnection
    ): Promise<readonly DatabaseRow[]>
    {
        // A table reference carries one column object per declared
        // property, and the via column is one of the part table's.
        const viaColumn = Reflect.get(partBinding.part.table, partBinding.viaPropertyName) as Expression<DatabaseValue, string, boolean>;
        const partRows = connection.from(partBinding.part.table) as unknown as SelectQueryBuilder<RepositoryQueryState>;

        return await partRows
            .where(viaColumn.in(ownerKeyValues))
            .orderBy(...partBinding.keyMatcher.orderByKey())
            .get();
    }
}
