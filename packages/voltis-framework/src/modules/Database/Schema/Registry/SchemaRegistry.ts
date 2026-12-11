import { EnumColumnDefinition } from "#voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";
import type { EnumSite } from "#voltis/modules/Database/Schema/Registry/Types/EnumSite";
import type { EnumTypeIdentity } from "#voltis/modules/Database/Query/Expressions/Types/EnumTypeIdentity";
import type { ExportSite } from "#voltis/modules/Database/Schema/Registry/Types/ExportSite";
import type { RegisteredEnum } from "#voltis/modules/Database/Schema/Registry/Types/RegisteredEnum";
import type { RegisteredTable } from "#voltis/modules/Database/Schema/Registry/Types/RegisteredTable";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import type { TableReference } from "#voltis/modules/Database/Schema/TableReference";

type RegisteredTableEntry = {
    readonly definition: TableDefinition;
    readonly identityKey: string;
    readonly references: TableReference<string, ColumnDefinitions>[];
    readonly sites: ExportSite[];
};

type RegisteredEnumEntry = {
    readonly definition: EnumColumnDefinition<ColumnState>;
    readonly identityKey: string;
    readonly sites: EnumSite[];
};

/**
 * Every table reference and enum declaration a scan found, keyed by
 * the declaration object's identity — so a barrel re-export, a second
 * export name and an `alias()` of one table fold into one entry with
 * several sites, and only a second `table()` call is a second table.
 * Pure: it holds what it is given and answers questions about it; the
 * scan that fills it lives in the console module.
 */
export class SchemaRegistry
{
    private readonly tablesByDefinition: Map<TableDefinition, RegisteredTableEntry> = new Map();
    private readonly enumsByDefinition: Map<EnumColumnDefinition<ColumnState>, RegisteredEnumEntry> = new Map();

    /** `schema.name`, or the bare name outside a schema — the identity a duplicate is judged by. */
    public static tableIdentityKey(definition: TableDefinition): string
    {
        return definition.schema === null ? definition.name : `${definition.schema}.${definition.name}`;
    }

    public static enumIdentityKey(identity: EnumTypeIdentity): string
    {
        return identity.schemaName === null ? identity.typeName : `${identity.schemaName}.${identity.typeName}`;
    }

    /** Registers a table reference under its definition, and every enum declaration reachable through its columns. */
    public registerTable(reference: TableReference<string, ColumnDefinitions>, site: ExportSite): void
    {
        const definition = reference.$definition;
        const entry = this.tablesByDefinition.get(definition) ?? {
            definition,
            identityKey: SchemaRegistry.tableIdentityKey(definition),
            references: [],
            sites: [],
        };

        if (entry.references.includes(reference) === false)
        {
            entry.references.push(reference);
        }

        entry.sites.push(site);
        this.tablesByDefinition.set(definition, entry);

        for (const column of definition.columns)
        {
            if (column.definition instanceof EnumColumnDefinition)
            {
                this.registerEnum(column.definition, {
                    source: site.source,
                    exportName: null,
                    tableName: SchemaRegistry.tableIdentityKey(definition),
                    propertyName: column.propertyName,
                });
            }
        }
    }

    public registerEnum(definition: EnumColumnDefinition<ColumnState>, site: EnumSite): void
    {
        const entry = this.enumsByDefinition.get(definition) ?? {
            definition,
            identityKey: SchemaRegistry.enumIdentityKey(definition.enumType),
            sites: [],
        };

        entry.sites.push(site);
        this.enumsByDefinition.set(definition, entry);
    }

    public tables(): readonly RegisteredTable[]
    {
        return [...this.tablesByDefinition.values()];
    }

    public enums(): readonly RegisteredEnum[]
    {
        return [...this.enumsByDefinition.values()];
    }

    /** Every registered table carrying this unqualified name — the fallback when a reference cannot be resolved by identity. */
    public findTablesNamed(tableName: string): readonly RegisteredTable[]
    {
        return this.tables().filter((table) => table.definition.name === tableName);
    }

    /** The table one of whose registered references owns this exact column object, or `null`. */
    public findTableOwningColumn(column: object): RegisteredTable | null
    {
        for (const table of this.tablesByDefinition.values())
        {
            for (const reference of table.references)
            {
                if ((reference.$columns as readonly object[]).includes(column))
                {
                    return table;
                }
            }
        }

        return null;
    }
}
