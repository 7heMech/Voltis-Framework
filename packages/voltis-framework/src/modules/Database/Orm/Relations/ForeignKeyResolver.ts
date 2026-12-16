import { RepositoryDefinitionError } from "#voltis/modules/Database/Errors/RepositoryDefinitionError";
import { KeyColumnTypes } from "#voltis/modules/Database/Orm/Internal/KeyColumnTypes";
import { PersistedSubject } from "#voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { RelationNode } from "#voltis/modules/Database/Orm/Relations/RelationNode";
import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { ResolvedRelationKeys } from "#voltis/modules/Database/Orm/Types/ResolvedRelationKeys";
import { ColumnOwnership } from "#voltis/modules/Database/Schema/ColumnOwnership";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { ResolvedForeignKey } from "#voltis/modules/Database/Schema/Types/ResolvedForeignKey";

/**
 * A one-column foreign key: its column on the referencing table, and
 * the column it references.
 */
type OneColumnForeignKey = {
    readonly columnPropertyName: string;
    readonly referenced: ReferencedColumn;
};

/**
 * What to say when a relation finds no foreign key to follow, and when
 * it finds several.
 */
type ForeignKeyCountProblems = {
    readonly none: string;
    readonly several: string;
};

/**
 * Works out which foreign keys a relation follows, from the tables'
 * declared foreign keys, the first time a read or a filter asks for
 * the relation: by then every schema file has loaded, so each key's
 * target can be read.
 * A declaration the schema does not support is refused with
 * `RepositoryDefinitionError`, naming the relation and the fix:
 *
 * - a `belongsTo()` column that is not the owner's, or has no foreign
 *   key to the related table;
 * - a `hasOne()` / `hasMany()` whose related table has no foreign key
 *   to the owner, or several with none named, or a named column that
 *   is not the related table's or has no foreign key to the owner;
 * - a `belongsToMany()` pivot without exactly one foreign key to each
 *   side, or one joining a table to itself;
 * - a foreign key over several columns, which relations do not follow;
 * - a related table without a primary key, since the rows a relation
 *   loads are tracked by their key;
 * - a key column of a type the ORM does not key rows by
 *   (`KeyColumnTypes`), on either table or the pivot.
 */
export class ForeignKeyResolver
{
    public static readonly displayName: string = "ForeignKeyResolver";

    /**
     * The columns the relation matches rows by. Refused, as the class
     * says, when the schema does not support the declaration, when its
     * related table has no primary key, and when a column it matches rows
     * on is of a type the ORM does not key rows by.
     */
    public static resolveKeys(node: RelationNode, repositoryName: string): ResolvedRelationKeys
    {
        const keys = ForeignKeyResolver.resolveDeclaredKeys(node, repositoryName);
        const target = node.relation.target;

        if (target.$definition.primaryKey.length === 0)
        {
            throw ForeignKeyResolver.definitionError(
                repositoryName,
                node,
                `its related table '${ForeignKeyResolver.tableName(target)}' declares no primary key, and the rows a ` +
                `relation loads are tracked by their key. Declare one with .primaryKey() on a column, or the table's ` +
                `primaryKey option for a composite key.`
            );
        }

        ForeignKeyResolver.requireSupportedKeyColumns(node, keys, repositoryName);

        return keys;
    }

    /** Refuses a relation that matches rows on a column of a type the ORM does not key rows by. */
    private static requireSupportedKeyColumns(node: RelationNode, keys: ResolvedRelationKeys, repositoryName: string): void
    {
        const keyColumns: [AnyTable, string][] = [[node.ownerTable, keys.ownerColumn], [node.relation.target, keys.targetColumn]];

        if (keys.kind === "belongs-to-many")
        {
            keyColumns.push([keys.pivot, keys.pivotOwnerColumn], [keys.pivot, keys.pivotTargetColumn]);
        }

        for (const [keyTable, columnPropertyName] of keyColumns)
        {
            const keyColumn = keyTable.$definition.column(columnPropertyName).definition;

            if (KeyColumnTypes.isSupported(keyColumn) === false)
            {
                throw ForeignKeyResolver.definitionError(repositoryName, node, KeyColumnTypes.unsupportedKeyProblem(
                    `its key column '${ForeignKeyResolver.tableName(keyTable)}.${columnPropertyName}'`,
                    keyColumn.sqlType
                ));
            }
        }
    }

    private static resolveDeclaredKeys(node: RelationNode, repositoryName: string): ResolvedRelationKeys
    {
        const declaredKeys = node.relation.declaredKeys;

        switch (declaredKeys.kind)
        {
            case "belongs-to":
                return ForeignKeyResolver.resolveBelongsTo(node, declaredKeys.via, repositoryName);
            case "has-one":
            case "has-many":
                return ForeignKeyResolver.resolveHas(node, declaredKeys.kind, declaredKeys.via, repositoryName);
            case "belongs-to-many":
                return ForeignKeyResolver.resolveBelongsToMany(node, declaredKeys.pivot, repositoryName);
        }
    }

    /**
     * A `belongsTo()` follows the foreign key on its own column, the
     * owner's, to the related table: the owner's cell holds the value
     * of the related row's referenced column.
     */
    private static resolveBelongsTo(node: RelationNode, via: ReferencedColumn, repositoryName: string): ResolvedRelationKeys
    {
        const owner = node.ownerTable;
        const target = node.relation.target;
        const ownerName = ForeignKeyResolver.tableName(owner);
        const targetName = ForeignKeyResolver.tableName(target);

        if (ColumnOwnership.ownerOf(via)?.$definition !== owner.$definition)
        {
            throw ForeignKeyResolver.definitionError(
                repositoryName,
                node,
                `its column '${via.$table}.${via.$column}' is not a column of '${ownerName}', the table the relation ` +
                `hangs from. Name the column of '${ownerName}' holding the key of '${targetName}'.`
            );
        }

        const foreignKey = ForeignKeyResolver.requireOneForeignKey(
            repositoryName,
            node,
            ForeignKeyResolver.foreignKeysOn(owner, via.$column, target),
            {
                none: `its column '${via.$column}' has no foreign key to '${targetName}', so the relation cannot ` +
                    `tell which column of '${targetName}' it holds. Declare one with .references(() => ...) or ` +
                    `foreignId(...).`,
                several: `its column '${via.$column}' has several foreign keys to '${targetName}', so the relation ` +
                    `cannot tell which one it follows. Keep one.`,
            }
        );

        return {
            kind: "belongs-to",
            ownerColumn: foreignKey.columnPropertyName,
            targetColumn: foreignKey.referenced.$column,
            isNullable: owner.$definition.column(foreignKey.columnPropertyName).definition.isNullable,
        };
    }

    /**
     * A `hasOne()` / `hasMany()` follows the related table's foreign key
     * to the owner: the one named, or, when none is named, the only one
     * there is.
     */
    private static resolveHas(
        node: RelationNode,
        kind: "has-one" | "has-many",
        via: ReferencedColumn | null,
        repositoryName: string
    ): ResolvedRelationKeys
    {
        const owner = node.ownerTable;
        const target = node.relation.target;
        const ownerName = ForeignKeyResolver.tableName(owner);
        const targetName = ForeignKeyResolver.tableName(target);

        if (via !== null && ColumnOwnership.ownerOf(via)?.$definition !== target.$definition)
        {
            throw ForeignKeyResolver.definitionError(
                repositoryName,
                node,
                `its column '${via.$table}.${via.$column}' is not a column of '${targetName}', the related table. ` +
                `Name the column of '${targetName}' holding the key of '${ownerName}'.`
            );
        }

        if (via !== null)
        {
            const foreignKey = ForeignKeyResolver.requireOneForeignKey(
                repositoryName,
                node,
                ForeignKeyResolver.foreignKeysOn(target, via.$column, owner),
                {
                    none: `its column '${via.$column}' has no foreign key to '${ownerName}'. Declare one with ` +
                        `.references(() => ...) or foreignId(...).`,
                    several: `its column '${via.$column}' has several foreign keys to '${ownerName}', so the relation ` +
                        `cannot tell which one it follows. Keep one.`,
                }
            );

            return { kind: kind, ownerColumn: foreignKey.referenced.$column, targetColumn: foreignKey.columnPropertyName };
        }

        const foreignKeys = ForeignKeyResolver.foreignKeysTo(target, owner);
        const columnLists = foreignKeys.map((foreignKey) =>
            foreignKey.columns.map((column) => `'${column.propertyName}'`).join(", ")
        );
        const foreignKey = ForeignKeyResolver.requireOneForeignKey(repositoryName, node, foreignKeys, {
            none: `'${targetName}' has no foreign key to '${ownerName}'. Declare one on '${targetName}' with ` +
                `.references(() => ...) or foreignId(...).`,
            several: `'${targetName}' has several foreign keys to '${ownerName}' (${columnLists.join("; ")}), and the ` +
                `relation names none of them. Name the one it follows by passing its column to ` +
                `${kind === "has-one" ? "hasOne" : "hasMany"}().`,
        });

        return { kind: kind, ownerColumn: foreignKey.referenced.$column, targetColumn: foreignKey.columnPropertyName };
    }

    /**
     * A `belongsToMany()` follows the pivot's two foreign keys: the one
     * to the owner and the one to the related table, exactly one each.
     */
    private static resolveBelongsToMany(node: RelationNode, pivot: AnyTable, repositoryName: string): ResolvedRelationKeys
    {
        const owner = node.ownerTable;
        const target = node.relation.target;
        const pivotName = ForeignKeyResolver.tableName(pivot);
        const ownerName = ForeignKeyResolver.tableName(owner);
        const targetName = ForeignKeyResolver.tableName(target);

        if (owner.$definition === target.$definition)
        {
            throw ForeignKeyResolver.definitionError(
                repositoryName,
                node,
                `its pivot '${pivotName}' joins '${ownerName}' to itself, so its foreign keys cannot tell the owner's ` +
                `side from the related side. A relation from a table to itself through a pivot is not supported yet.`
            );
        }

        const toOwner = ForeignKeyResolver.foreignKeysTo(pivot, owner);
        const toTarget = ForeignKeyResolver.foreignKeysTo(pivot, target);
        const [ownerForeignKey, ...laterOwnerForeignKeys] = toOwner;
        const [targetForeignKey, ...laterTargetForeignKeys] = toTarget;

        if (
            ownerForeignKey === undefined
            || targetForeignKey === undefined
            || laterOwnerForeignKeys.length > 0
            || laterTargetForeignKeys.length > 0
        )
        {
            throw ForeignKeyResolver.definitionError(
                repositoryName,
                node,
                `its pivot '${pivotName}' has ${ForeignKeyResolver.countOf(toOwner.length)} to '${ownerName}' and ` +
                `${ForeignKeyResolver.countOf(toTarget.length)} to '${targetName}', and a pivot needs exactly one ` +
                `foreign key to each side.`
            );
        }

        const ownerKey = ForeignKeyResolver.requireOneColumn(repositoryName, node, ownerForeignKey);
        const targetKey = ForeignKeyResolver.requireOneColumn(repositoryName, node, targetForeignKey);

        return {
            kind: "belongs-to-many",
            pivot: pivot,
            ownerColumn: ownerKey.referenced.$column,
            pivotOwnerColumn: ownerKey.columnPropertyName,
            pivotTargetColumn: targetKey.columnPropertyName,
            targetColumn: targetKey.referenced.$column,
        };
    }

    /**
     * The one foreign key of `foreignKeys`, as one column and the column
     * it references; refused when there is none, when there are several,
     * or when it spans several columns.
     */
    private static requireOneForeignKey(
        repositoryName: string,
        node: RelationNode,
        foreignKeys: readonly ResolvedForeignKey[],
        problems: ForeignKeyCountProblems
    ): OneColumnForeignKey
    {
        const [foreignKey, ...laterForeignKeys] = foreignKeys;

        if (foreignKey === undefined)
        {
            throw ForeignKeyResolver.definitionError(repositoryName, node, problems.none);
        }

        if (laterForeignKeys.length > 0)
        {
            throw ForeignKeyResolver.definitionError(repositoryName, node, problems.several);
        }

        return ForeignKeyResolver.requireOneColumn(repositoryName, node, foreignKey);
    }

    /**
     * A foreign key as its one column and the column it references;
     * refused when it spans several.
     */
    private static requireOneColumn(repositoryName: string, node: RelationNode, foreignKey: ResolvedForeignKey): OneColumnForeignKey
    {
        const [onlyColumn, ...laterColumns] = foreignKey.columns;
        const [onlyReferenced, ...laterReferenced] = foreignKey.target();

        if (onlyColumn === undefined || onlyReferenced === undefined || laterColumns.length > 0 || laterReferenced.length > 0)
        {
            throw ForeignKeyResolver.definitionError(
                repositoryName,
                node,
                `the foreign key it follows, '${foreignKey.name}', spans several columns, and relations follow ` +
                `one-column foreign keys only.`
            );
        }

        return { columnPropertyName: onlyColumn.propertyName, referenced: onlyReferenced };
    }

    /** The foreign keys of `table` that reference `referencedTable`. */
    private static foreignKeysTo(table: AnyTable, referencedTable: AnyTable): readonly ResolvedForeignKey[]
    {
        return table.$definition.foreignKeys.filter((foreignKey) => ForeignKeyResolver.references(foreignKey, referencedTable));
    }

    /**
     * The foreign keys of `table` over `columnPropertyName` that reference
     * `referencedTable`.
     */
    private static foreignKeysOn(table: AnyTable, columnPropertyName: string, referencedTable: AnyTable): readonly ResolvedForeignKey[]
    {
        return ForeignKeyResolver.foreignKeysTo(table, referencedTable).filter((foreignKey) =>
            foreignKey.columns.some((column) => column.propertyName === columnPropertyName)
        );
    }

    /**
     * Whether a foreign key's referenced columns belong to `table`,
     * compared by definition, so a key naming an alias of the table
     * counts.
     */
    private static references(foreignKey: ResolvedForeignKey, table: AnyTable): boolean
    {
        const referencedColumns = foreignKey.target();

        return referencedColumns.length > 0
            && referencedColumns.every((referenced) => ColumnOwnership.ownerOf(referenced)?.$definition === table.$definition);
    }

    private static definitionError(repositoryName: string, node: RelationNode, problem: string): RepositoryDefinitionError
    {
        return new RepositoryDefinitionError(repositoryName, `the relation '${node.path}' — ${problem}`);
    }

    private static tableName(table: AnyTable): string
    {
        return PersistedSubject.tableNameOf(table.$definition);
    }

    private static countOf(count: number): string
    {
        return `${count} foreign key${count === 1 ? "" : "s"}`;
    }
}
