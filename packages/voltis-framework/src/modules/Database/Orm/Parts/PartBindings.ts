import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { KeyColumnTypes } from "#voltis/modules/Database/Orm/Internal/KeyColumnTypes";
import { getGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { getGlobalUnitOfWorkEngine } from "#voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { PersistedSubject } from "#voltis/modules/Database/Orm/Internal/PersistedSubject";
import { DuplicateTranslator } from "#voltis/modules/Database/Orm/Repositories/Internal/DuplicateTranslator";
import { EntityPersistence } from "#voltis/modules/Database/Orm/Repositories/Internal/EntityPersistence";
import { ManagedColumnResolver } from "#voltis/modules/Database/Orm/Repositories/Internal/ManagedColumnResolver";
import { PersistenceBindingAssembler } from "#voltis/modules/Database/Orm/Repositories/Internal/PersistenceBindingAssembler";
import { PrimaryKeyMatcher } from "#voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { OwnedPartBinding } from "#voltis/modules/Database/Orm/Types/OwnedPartBinding";
import type { AnyOwnedPart, PartDeclarations } from "#voltis/modules/Database/Orm/Types/PartDeclarations";
import type { PersistenceMapping } from "#voltis/modules/Database/Orm/Types/PersistenceMapping";
import { ColumnOwnership } from "#voltis/modules/Database/Schema/ColumnOwnership";
import { ConstraintDeferrability } from "#voltis/modules/Database/Types/ConstraintDeferrability";

/** The repository a set of parts is bound for: what its objects are tracked as, and its name for messages. */
type BindingRepository = {
    readonly mapping: PersistenceMapping;
    readonly repositoryName: string;
};

/**
 * Checks an aggregate repository's part declarations and binds each for
 * the unit of work, at every level of nested parts. A part must point at
 * its owner the way the commit relies on, so each is refused with
 * `RepositoryDefinitionError`, naming the fix, unless:
 *
 * - its via column is a column of its own table, NOT NULL — a part
 *   always has an owner — with a foreign key to the owner's one-column
 *   primary key that is not checked only at COMMIT, so the commit writes
 *   the owner's row before its parts' and deletes them the other way
 *   round;
 * - its table has a primary key of its own, which the via column is not
 *   part of, since the framework fills it;
 * - its table is on its owner's connection, since an aggregate is
 *   written in one transaction.
 */
export class PartBindings
{
    public static readonly displayName: string = "PartBindings";

    /** The bindings of the parts `ownerTable`'s objects own. */
    public static bind(
        declarations: PartDeclarations,
        ownerTable: AnyTable,
        repository: BindingRepository
    ): readonly OwnedPartBinding[]
    {
        return Object.entries(declarations).map(([partName, part]) => PartBindings.bindPart(partName, part, ownerTable, repository));
    }

    private static bindPart(partName: string, part: AnyOwnedPart, ownerTable: AnyTable, repository: BindingRepository): OwnedPartBinding
    {
        const ownerKeyPropertyName = PartBindings.requireOneColumnOwnerKey(partName, ownerTable, repository);

        PartBindings.requireViaToOwner(partName, part, ownerTable, ownerKeyPropertyName, repository);
        PartBindings.requireSameConnection(partName, part, ownerTable, repository);

        const keyMatcher = new PrimaryKeyMatcher(part.table, repository.repositoryName);

        if (keyMatcher.keyPropertyNames.includes(part.viaPropertyName))
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                `its table '${PartBindings.tableName(part.table)}' has a primary key that includes its via column ` +
                `'${part.viaPropertyName}', which the framework fills from the owner's key. Give the part's table a ` +
                `key of its own.`
            );
        }

        const entityPersistence = new EntityPersistence(
            part.table,
            keyMatcher,
            repository.mapping,
            repository.repositoryName,
            (partObject) => part.writeShapeOf(partObject)
        );

        return {
            name: partName,
            part: part,
            viaPropertyName: part.viaPropertyName,
            ownerKeyPropertyName: ownerKeyPropertyName,
            keyMatcher: keyMatcher,
            binding: PersistenceBindingAssembler.assemble(
                part.table,
                repository.mapping,
                keyMatcher,
                DuplicateTranslator.forPrimaryKeyOnly(part.table, repository.mapping),
                ManagedColumnResolver.forRepository(repository.repositoryName, part.table),
                {
                    readWriteShape: (partObject) => entityPersistence.readWriteShape(partObject),
                    readKey: (partObject) => entityPersistence.readKey(partObject),
                    changedKeyColumns: (partObject, loadedKey) => entityPersistence.changedKeyColumns(partObject, loadedKey),
                    requireInsertable: (partObject) => entityPersistence.requireInsertable(partObject),
                    applyInsertedRow: (partObject, storedRow, plannedWriteShape) =>
                        entityPersistence.applyInsertedRow(partObject, storedRow, plannedWriteShape),
                    applyUpdatedRow: (partObject, writtenManagedValues, plannedWriteShape) =>
                        entityPersistence.applyUpdatedRow(partObject, writtenManagedValues, plannedWriteShape),
                    ownedParts: PartBindings.bind(part.nestedParts, part.table, repository),
                }
            ),
        };
    }

    /** The owner's one key column, which a part's via column references. */
    private static requireOneColumnOwnerKey(partName: string, ownerTable: AnyTable, repository: BindingRepository): string
    {
        const [onlyKeyPropertyName, ...laterKeyPropertyNames] = ownerTable.$definition.primaryKey;

        if (onlyKeyPropertyName === undefined || laterKeyPropertyNames.length > 0)
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                `its owner's table '${PartBindings.tableName(ownerTable)}' does not have a one-column primary key, ` +
                `and a part's via column points at its owner's key. Give the owner's table a one-column key.`
            );
        }

        return onlyKeyPropertyName;
    }

    private static requireViaToOwner(
        partName: string,
        part: AnyOwnedPart,
        ownerTable: AnyTable,
        ownerKeyPropertyName: string,
        repository: BindingRepository
    ): void
    {
        const partDefinition = part.table.$definition;
        const viaPropertyName = part.viaPropertyName;
        const ownerKeyName = `${PartBindings.tableName(ownerTable)}.${ownerKeyPropertyName}`;

        if (ColumnOwnership.ownerOf(part.via) !== part.table)
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                `its via column '${part.via.$table}.${viaPropertyName}' is not a column of the part's own table ` +
                `'${PartBindings.tableName(part.table)}'. Name the part table's foreign key to its owner.`
            );
        }

        const viaColumn = partDefinition.columns.find((column) => column.propertyName === viaPropertyName);

        if (viaColumn !== undefined && KeyColumnTypes.isSupported(viaColumn.definition) === false)
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                KeyColumnTypes.unsupportedKeyProblem(`its via column '${viaPropertyName}'`, viaColumn.definition.sqlType)
            );
        }

        if (viaColumn === undefined || viaColumn.definition.isNullable)
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                `its via column '${viaPropertyName}' is nullable, and a part always has an owner. Declare the column ` +
                `NOT NULL.`
            );
        }

        const viaForeignKey = partDefinition.foreignKeys.find((foreignKey) =>
        {
            const [onlyColumn, ...laterColumns] = foreignKey.columns;
            const [onlyTarget, ...laterTargets] = foreignKey.target();

            return onlyColumn?.propertyName === viaPropertyName
                && laterColumns.length === 0
                && onlyTarget !== undefined
                && laterTargets.length === 0
                && ColumnOwnership.ownerOf(onlyTarget) === ownerTable
                && onlyTarget.$column === ownerKeyPropertyName;
        });

        if (viaForeignKey === undefined)
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                `its via column '${viaPropertyName}' has no foreign key to its owner's key '${ownerKeyName}', and ` +
                `the commit orders a part's writes after its owner's by that key. Declare it with ` +
                `.references(() => ...) or foreignId(...).`
            );
        }

        if (viaForeignKey.deferrable === ConstraintDeferrability.InitiallyDeferred)
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                `its via column's foreign key to '${ownerKeyName}' is declared deferrable initially deferred, so it ` +
                `does not order the part's writes after its owner's. Declare that foreign key without the deferral.`
            );
        }
    }

    private static requireSameConnection(partName: string, part: AnyOwnedPart, ownerTable: AnyTable, repository: BindingRepository): void
    {
        const defaultConnectionName = (): string =>
        {
            // The unit of work's slot is read first, so a repository used
            // before the Database module's boot is refused with that
            // slot's message, which names repositories, rather than with
            // the manager's, which names DB.* and db().
            getGlobalUnitOfWorkEngine();

            return getGlobalDatabaseManager().defaultConnectionName();
        };
        const partConnectionName = part.table.$definition.connection ?? defaultConnectionName();
        const ownerConnectionName = ownerTable.$definition.connection ?? defaultConnectionName();

        if (partConnectionName !== ownerConnectionName)
        {
            throw PartBindings.definitionError(
                repository,
                partName,
                `its table '${PartBindings.tableName(part.table)}' is on connection '${partConnectionName}', its ` +
                `owner's table '${PartBindings.tableName(ownerTable)}' on '${ownerConnectionName}', and an aggregate ` +
                `is written in one transaction on one connection. Keep the part's table on its owner's connection.`
            );
        }
    }

    private static definitionError(repository: BindingRepository, partName: string, problem: string): RepositoryDefinitionError
    {
        return new RepositoryDefinitionError(repository.repositoryName, `the part '${partName}' — ${problem}`);
    }

    private static tableName(table: AnyTable): string
    {
        return PersistedSubject.tableNameOf(table.$definition);
    }
}
