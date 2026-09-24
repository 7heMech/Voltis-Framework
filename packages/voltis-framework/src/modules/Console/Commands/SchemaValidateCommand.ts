import { Command } from "@voltis/modules/Console/Command";
import { SchemaSourceDiscoverer } from "@voltis/modules/Console/SchemaValidation/SchemaSourceDiscoverer";
import { SchemaSourceLoader } from "@voltis/modules/Console/SchemaValidation/SchemaSourceLoader";
import { SchemaValidator } from "@voltis/modules/Database/Schema/Registry/SchemaValidator";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import type { SchemaFinding } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFinding";

/**
 * Implements `voltis schema:validate` — the one place the app's
 * `table()` declarations are checked against EACH OTHER: a table
 * declared twice, a foreign key whose target is not a scanned table or
 * is not that table's primary key or a unique constraint, an enum type
 * name with two value lists, and a file that fails to import. It
 * touches no database: whether the declarations match Postgres is the
 * developer's to keep, until DDL and migrations ship.
 *
 * Bootless: it imports the schema files with no config tree, no `.env`
 * and no bound facades, which is why a file that reads any of those at
 * module scope is reported as needing a booted application rather
 * than as a broken declaration. Development only — a production
 * bundle has no source tree to scan, and the command says so.
 *
 * This is the console module reaching into the Database module's pure
 * `Schema/Registry/` classes directly, past the barrel: the Database
 * module must not gain filesystem discovery, and the registry and
 * validator are pure, so the scan lives here beside the manifest's
 * discoverer and the I/O stays in the module that owns the terminal.
 * Every string rendered below came off disk — module and file names,
 * table, column and enum names, error text — and is sanitised at the
 * render site.
 *
 * TODO(VOLT-520, VOLT-523): post-MVP, this command may gain a `--live`
 * option that also checks the declarations against the database they
 * point at, and a report output (`--json`, and an HTML report of the
 * declared schema and its findings) beside the terminal rendering.
 */
export class SchemaValidateCommand extends Command
{
    public static override readonly displayName: string = "SchemaValidateCommand";

    public static readonly signature = defineSignature("schema:validate");

    public static readonly description = "Check the app's table() declarations against each other: duplicate tables, foreign-key targets and enum conflicts.";

    public async handle(): Promise<number>
    {
        const basePath = this.context.basePath;
        const discovery = await new SchemaSourceDiscoverer().discover(basePath);

        if (discovery.outcome === "no-scan-roots")
        {
            this.fail(
                `No schema roots to scan under '${this.io.sanitise(basePath)}' — schema:validate reads ` +
                "modules/*/Infrastructure/Persistence/Schema/ and shared/Infrastructure/Persistence/Schema/ from source, so it runs " +
                "in development against the app root, never against a production bundle."
            );
        }

        if (discovery.files.length === 0 && discovery.findings.length === 0)
        {
            this.io.comment("No schema files found under modules/*/Infrastructure/Persistence/Schema/ or shared/Infrastructure/Persistence/Schema/ — nothing to validate.");

            return Command.SUCCESS;
        }

        if (this.io.isVerbose())
        {
            for (const file of discovery.files)
            {
                this.io.comment(`Scanning ${this.io.sanitise(file.relativePath)}`);
            }
        }

        const report = await new SchemaSourceLoader().load(discovery.files);
        const findings = SchemaValidator.sort([
            ...discovery.findings,
            ...report.findings,
            ...new SchemaValidator().validate(report.registry),
        ]);

        if (findings.length > 0)
        {
            return this.renderFindings(findings);
        }

        const modules = [...new Set(report.loadedFiles.map((file) => file.source.module))].sort();

        // The registry holds one entry per enum declaration object, and a
        // column modifier returns a copy of the declaration
        // (`planType.default('free')`), so the line counts the types the
        // objects name.
        const enumTypeCount = new Set(report.registry.enums().map((registeredEnum) => registeredEnum.identityKey)).size;

        this.io.success(
            `Schema valid: ${report.registry.tables().length} table(s), ${enumTypeCount} enum type(s) across ` +
            `${report.loadedFiles.length} file(s) (${this.io.sanitise(modules.join(", "))}).`
        );

        return Command.SUCCESS;
    }

    private renderFindings(findings: readonly SchemaFinding[]): never
    {
        for (const finding of findings)
        {
            const table = finding.tableName === null ? "" : ` — ${this.io.sanitise(finding.tableName)}`;

            this.io.error(`${this.io.failureGlyph()}[${this.io.sanitise(finding.source.module)}] ${this.io.sanitise(finding.source.file)}${table}`);
            this.io.error(`  ${this.io.sanitise(finding.message)}`);
        }

        const fileCount = new Set(findings.map((finding) => finding.source.file)).size;

        return this.fail(`Schema validation failed: ${findings.length} problem(s) in ${fileCount} file(s).`);
    }
}
