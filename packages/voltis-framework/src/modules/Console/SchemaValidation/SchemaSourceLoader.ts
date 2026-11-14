import { BootlessAccessErrorSignatures } from "@voltis/modules/Console/SchemaValidation/BootlessAccessErrorSignatures";
import { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import { SchemaFindingKind } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFindingKind";
import { SchemaRegistry } from "@voltis/modules/Database/Schema/Registry/SchemaRegistry";
import { TableReference } from "@voltis/modules/Database/Schema/TableReference";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { DiscoveredSchemaSourceFile } from "@voltis/modules/Console/SchemaValidation/Types/DiscoveredSchemaSourceFile";
import type { SchemaFinding } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFinding";
import type { SchemaSourceLoadReport } from "@voltis/modules/Console/SchemaValidation/Types/SchemaSourceLoadReport";

/**
 * Imports the scanned schema files one at a time, in sorted order, and
 * registers what they export: every `TableReference` and every enum
 * declaration, found by `instanceof` against the framework's own
 * classes — a table reference that walks and quacks but fails the
 * check was built by a second copy of the framework, and is reported
 * rather than trusted. An import that throws is a finding and the run
 * continues; a throw with the bootless signature (a facade, `config()`
 * or `env()` read at module scope, in this file or anything it
 * imports) is reported as needing a booted application, since the
 * command runs with no config tree, no `.env` and no bound facades.
 * The loader awaits nothing an imported module starts and opens
 * nothing itself.
 */
export class SchemaSourceLoader
{
    public static readonly displayName: string = "SchemaSourceLoader";

    public async load(files: readonly DiscoveredSchemaSourceFile[]): Promise<SchemaSourceLoadReport>
    {
        const registry = new SchemaRegistry();
        const loadedFiles: DiscoveredSchemaSourceFile[] = [];
        const findings: SchemaFinding[] = [];

        for (const file of files)
        {
            let importedModule: Record<string, unknown>;

            try
            {
                importedModule = await import(file.absolutePath);
            }
            catch (error)
            {
                findings.push(SchemaSourceLoader.importFinding(file, error));

                continue;
            }

            loadedFiles.push(file);
            findings.push(...this.registerExports(registry, file, importedModule));
        }

        return { registry, loadedFiles, findings };
    }

    private registerExports(registry: SchemaRegistry, file: DiscoveredSchemaSourceFile, importedModule: Record<string, unknown>): readonly SchemaFinding[]
    {
        const findings: SchemaFinding[] = [];
        const exports = Object.entries(importedModule).sort(([left], [right]) => left.localeCompare(right));

        for (const [exportName, exported] of exports)
        {
            if (exported instanceof TableReference)
            {
                registry.registerTable(exported, { source: file.source, exportName });
            }
            else if (exported instanceof EnumColumnDefinition)
            {
                registry.registerEnum(exported, { source: file.source, exportName, tableName: null, propertyName: null });
            }
            else if (SchemaSourceLoader.looksLikeTableReference(exported))
            {
                findings.push({
                    kind: SchemaFindingKind.ForeignCopy,
                    source: file.source,
                    tableName: exported.$name,
                    message:
                        `the export '${exportName}' looks like a table reference but was not built by this copy of the framework — ` +
                        "a second copy of voltis/database is installed; declarations from it cannot be validated",
                });
            }
        }

        return findings;
    }

    private static importFinding(file: DiscoveredSchemaSourceFile, error: unknown): SchemaFinding
    {
        if (BootlessAccessErrorSignatures.needsApplication(error))
        {
            return {
                kind: SchemaFindingKind.ImportNeedsApplication,
                source: file.source,
                tableName: null,
                message:
                    "this file, or something it imports, needs a booted application — schema:validate runs bootless; keep declarations " +
                    "free of config(), db() and facade calls at module scope",
            };
        }

        return {
            kind: SchemaFindingKind.ImportFailed,
            source: file.source,
            tableName: error instanceof SchemaDefinitionError ? error.tableName : null,
            message: `importing this file failed — ${SchemaSourceLoader.describeError(error)}`,
        };
    }

    /** The duck-typed shape of a table reference, for the foreign-copy report only; the framework's own are matched by class identity above. */
    private static looksLikeTableReference(value: unknown): value is { readonly $name: string }
    {
        return typeof value === "object" && value !== null
            && typeof (value as { $name?: unknown }).$name === "string"
            && typeof (value as { $definition?: unknown }).$definition === "object"
            && (value as { $definition?: unknown }).$definition !== null
            && Array.isArray((value as { $columns?: unknown }).$columns);
    }

    /** `error.name` is the instance field every framework error sets in its constructor — never `constructor.name`, which a minifier mangles. */
    private static describeError(error: unknown): string
    {
        return error instanceof Error ? `${error.name}: ${error.message}` : ThrownValueDescriber.textOf(error);
    }
}
