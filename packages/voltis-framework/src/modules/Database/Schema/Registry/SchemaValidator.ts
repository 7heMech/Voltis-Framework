import { SchemaFindingKind } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFindingKind";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { EnumSite } from "@voltis/modules/Database/Schema/Registry/Types/EnumSite";
import type { ExportSite } from "@voltis/modules/Database/Schema/Registry/Types/ExportSite";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { RegisteredTable } from "@voltis/modules/Database/Schema/Registry/Types/RegisteredTable";
import type { ResolvedForeignKey } from "@voltis/modules/Database/Schema/Types/ResolvedForeignKey";
import type { SchemaFinding } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFinding";
import type { SchemaRegistry } from "@voltis/modules/Database/Schema/Registry/SchemaRegistry";

/**
 * The checks `schema:validate` runs across every declaration a scan
 * registered, none of which a single `table()` call can make on its
 * own: one table identity declared twice, a foreign key whose target
 * is not a scanned table or is not that table's whole primary key or a
 * whole unique constraint, and one enum type name carrying two value
 * lists. Pure: a registry in, sorted findings out, and it touches no
 * database — the declarations are checked against each other only.
 *
 * TODO(VOLT-520): a later phase may compare the declarations with a
 * live database as well — the command growing a `--live` option that
 * inspects the catalogue of each declared connection. That comparison
 * sits beside this class as its own step over the same registry; this
 * class stays pure and offline.
 */
export class SchemaValidator
{
    public validate(registry: SchemaRegistry): readonly SchemaFinding[]
    {
        return SchemaValidator.sort([
            ...this.findDuplicateTables(registry),
            ...this.findReferenceProblems(registry),
            ...this.findEnumConflicts(registry),
        ]);
    }

    /** Module, file, table, kind, message — the stable order the command prints in. */
    public static sort(findings: readonly SchemaFinding[]): readonly SchemaFinding[]
    {
        return [...findings].sort((left, right) =>
            left.source.module.localeCompare(right.source.module)
            || left.source.file.localeCompare(right.source.file)
            || (left.tableName ?? "").localeCompare(right.tableName ?? "")
            || left.kind.localeCompare(right.kind)
            || left.message.localeCompare(right.message)
        );
    }

    private findDuplicateTables(registry: SchemaRegistry): readonly SchemaFinding[]
    {
        const tablesByIdentity = new Map<string, RegisteredTable[]>();

        for (const table of registry.tables())
        {
            tablesByIdentity.set(table.identityKey, [...(tablesByIdentity.get(table.identityKey) ?? []), table]);
        }

        const findings: SchemaFinding[] = [];

        for (const [identityKey, tables] of tablesByIdentity)
        {
            if (tables.length < 2)
            {
                continue;
            }

            const sites = tables.flatMap((table) => table.sites);
            const firstSite = sites[0] as ExportSite;

            findings.push({
                kind: SchemaFindingKind.DuplicateTable,
                source: firstSite.source,
                tableName: identityKey,
                message:
                    `table '${identityKey}' is declared ${tables.length} times — ${sites.map((site) => SchemaValidator.describeExportSite(site)).join(", ")}; ` +
                    "one module owns a table, and the others import its declaration",
            });
        }

        return findings;
    }

    private findReferenceProblems(registry: SchemaRegistry): readonly SchemaFinding[]
    {
        const findings: SchemaFinding[] = [];

        for (const table of registry.tables())
        {
            for (const foreignKey of table.definition.foreignKeys)
            {
                const finding = this.checkForeignKey(registry, table, foreignKey);

                if (finding !== null)
                {
                    findings.push(finding);
                }
            }
        }

        return findings;
    }

    private checkForeignKey(registry: SchemaRegistry, table: RegisteredTable, foreignKey: ResolvedForeignKey): SchemaFinding | null
    {
        const source = (table.sites[0] as ExportSite).source;
        const tableName = table.identityKey;
        const subject = `the foreign key '${foreignKey.name}' of '${tableName}'`;
        let targets: readonly ReferencedColumn[];

        try
        {
            targets = foreignKey.target();
        }
        catch (error)
        {
            return {
                kind: SchemaFindingKind.ReferenceUnresolvable,
                source,
                tableName,
                message: `${subject} could not resolve its target — the references() thunk threw: ${SchemaValidator.describeError(error)}`,
            };
        }

        if (Array.isArray(targets) === false || targets.length === 0 || targets.some((target) => SchemaValidator.isColumnIdentity(target) === false))
        {
            return {
                kind: SchemaFindingKind.ReferenceUnresolvable,
                source,
                tableName,
                message: `${subject} references something that is not a column — a references() thunk returns column references, such as () => teams.id`,
            };
        }

        const targetTables = new Set<RegisteredTable>();

        for (const target of targets)
        {
            const resolved = this.resolveTargetTable(registry, target);

            if (resolved.outcome === "unresolved")
            {
                return { kind: resolved.kind, source, tableName, message: `${subject} ${resolved.problem}` };
            }

            targetTables.add(resolved.table);
        }

        if (targetTables.size > 1)
        {
            return {
                kind: SchemaFindingKind.ReferenceUnresolvable,
                source,
                tableName,
                message: `${subject} references columns of ${targetTables.size} different tables (${[...targetTables].map((target) => target.identityKey).join(", ")}) — one foreign key references one table`,
            };
        }

        const targetTable = [...targetTables][0] as RegisteredTable;
        const targetProperties = targets.map((target) => target.$column);

        for (const property of targetProperties)
        {
            if (targetTable.definition.hasColumn(property) === false)
            {
                return {
                    kind: SchemaFindingKind.ReferenceColumnUnknown,
                    source,
                    tableName,
                    message: `${subject} references '${targetTable.identityKey}.${property}', but '${targetTable.identityKey}' declares no column '${property}'`,
                };
            }
        }

        if (SchemaValidator.isKeyOf(targetTable, targetProperties) === false)
        {
            return {
                kind: SchemaFindingKind.ReferenceNotKey,
                source,
                tableName,
                message:
                    `${subject} references '${targetTable.identityKey}' columns (${targetProperties.join(", ")}), which are neither its primary key ` +
                    "nor one of its unique constraints — a foreign key references a whole primary key or a whole unique constraint",
            };
        }

        return null;
    }

    private resolveTargetTable(
        registry: SchemaRegistry,
        target: ReferencedColumn
    ): { readonly outcome: "resolved"; readonly table: RegisteredTable } | { readonly outcome: "unresolved"; readonly kind: SchemaFindingKind; readonly problem: string }
    {
        const owner = registry.findTableOwningColumn(target);

        if (owner !== null)
        {
            return { outcome: "resolved", table: owner };
        }

        const named = registry.findTablesNamed(target.$table);
        const reference = `'${target.$table}.${target.$column}'`;

        if (named.length === 0)
        {
            return {
                outcome: "unresolved",
                kind: SchemaFindingKind.ReferenceTargetUnknown,
                problem:
                    `references ${reference}, and no scanned file exports a table named '${target.$table}' — a table declared inline, ` +
                    "outside Infrastructure/Persistence/Schema/, is invisible to this scan",
            };
        }

        if (named.length > 1)
        {
            return {
                outcome: "unresolved",
                kind: SchemaFindingKind.ReferenceTargetAmbiguous,
                problem:
                    `references ${reference}, and ${named.length} scanned tables are named '${target.$table}' (${named.map((table) => table.identityKey).join(", ")}) ` +
                    "while none of them owns the referenced column object — import the target's declaration and reference its column",
            };
        }

        return { outcome: "resolved", table: named[0] as RegisteredTable };
    }

    private findEnumConflicts(registry: SchemaRegistry): readonly SchemaFinding[]
    {
        const enumsByIdentity = new Map<string, { readonly valueLists: Map<string, EnumSite[]> }>();

        for (const registeredEnum of registry.enums())
        {
            const group = enumsByIdentity.get(registeredEnum.identityKey) ?? { valueLists: new Map<string, EnumSite[]>() };
            const valuesKey = JSON.stringify(registeredEnum.definition.values);

            group.valueLists.set(valuesKey, [...(group.valueLists.get(valuesKey) ?? []), ...registeredEnum.sites]);
            enumsByIdentity.set(registeredEnum.identityKey, group);
        }

        const findings: SchemaFinding[] = [];

        for (const [identityKey, group] of enumsByIdentity)
        {
            if (group.valueLists.size < 2)
            {
                continue;
            }

            const descriptions = [...group.valueLists].map(([valuesKey, sites]) =>
                `${sites.map((site) => SchemaValidator.describeEnumSite(site)).join(", ")} with ${valuesKey}`
            );
            const firstSite = ([...group.valueLists.values()][0] as EnumSite[])[0] as EnumSite;

            findings.push({
                kind: SchemaFindingKind.EnumConflict,
                source: firstSite.source,
                tableName: firstSite.tableName,
                message:
                    `enum type '${identityKey}' is declared with ${group.valueLists.size} different value lists — ${descriptions.join("; ")}; ` +
                    "declare the type once and import it",
            });
        }

        return findings;
    }

    /** All target columns, as a set, equal the primary key or one unique constraint's column list — the same columns in any order. */
    private static isKeyOf(table: RegisteredTable, properties: readonly string[]): boolean
    {
        const candidates = [
            table.definition.primaryKey,
            ...table.definition.uniqueConstraints.map((constraint) => constraint.columns.map((column) => column.propertyName)),
        ];
        const wanted = new Set(properties);

        return candidates.some((candidate) => candidate.length === wanted.size && candidate.every((property) => wanted.has(property)));
    }

    private static isColumnIdentity(value: unknown): value is ReferencedColumn
    {
        return typeof value === "object" && value !== null
            && typeof (value as { $table?: unknown }).$table === "string"
            && typeof (value as { $column?: unknown }).$column === "string";
    }

    private static describeExportSite(site: ExportSite): string
    {
        return `${site.source.file} (${site.exportName})`;
    }

    private static describeEnumSite(site: EnumSite): string
    {
        const via = site.exportName !== null ? site.exportName : `${site.tableName ?? "?"}.${site.propertyName ?? "?"}`;

        return `${site.source.file} (${via})`;
    }

    private static describeError(error: unknown): string
    {
        return error instanceof Error ? `${error.name}: ${error.message}` : ThrownValueDescriber.textOf(error);
    }
}
