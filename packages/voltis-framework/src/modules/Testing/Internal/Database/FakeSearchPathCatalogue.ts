import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { ScriptableQueryResult } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";

/** One relation a `FakeSearchPathCatalogue` holds. */
export type FakeCatalogueRelation = {
    readonly schemaName: string;
    readonly tableName: string;

    /** Its kind as `pg_class.relkind` writes it: `r` for a table, `v` for a view. `r` when omitted. */
    readonly relationKind?: string;

    readonly columns: readonly { readonly name: string; readonly type: string }[];
};

/**
 * Answers the two statements `SearchPathTableInspector` sends, as a
 * database would whose search path names `searchPath`, every schema of it
 * existing but those `missingSchemas` names, and which holds `relations`:
 * Postgres passes over a missing schema, a name reaches the first relation
 * of that name among the schemas that exist, in the search path's order,
 * and an install creates in the first schema that exists. A search path
 * naming no schema that exists has no schema to create in.
 *
 * A fake-backed suite hands `answer()` to
 * `FakeDatabase.answerUnmatchedStatementsWith()`, or calls it first from an
 * answerer of its own; it answers `null` to every other statement.
 */
export class FakeSearchPathCatalogue
{
    public static readonly displayName: string = "FakeSearchPathCatalogue";

    private static readonly RELATION_STATEMENT_MARK: string = "to_regclass($1) as relation_id";

    private static readonly COLUMNS_STATEMENT_MARK: string = "from pg_attribute";

    public constructor(
        private readonly relations: readonly FakeCatalogueRelation[],
        private readonly searchPath: readonly string[] = ["public"],
        private readonly missingSchemas: readonly string[] = []
    ) {}

    /** A catalogue holding one table, `tableName` in `public`, with `columnNames`, each of type `text`; or none when it names no column. */
    public static withTable(tableName: string, columnNames: readonly string[]): FakeSearchPathCatalogue
    {
        if (columnNames.length === 0)
        {
            return new FakeSearchPathCatalogue([]);
        }

        return new FakeSearchPathCatalogue([{
            schemaName: "public",
            tableName: tableName,
            columns: columnNames.map((columnName) => ({ name: columnName, type: "text" })),
        }]);
    }

    public answer(statement: CompiledStatement): ScriptableQueryResult | null
    {
        if (statement.text.includes(FakeSearchPathCatalogue.RELATION_STATEMENT_MARK))
        {
            return { rows: [this.relationRowFor(statement)], affectedCount: null };
        }

        if (statement.text.includes(FakeSearchPathCatalogue.COLUMNS_STATEMENT_MARK))
        {
            const found = this.reachedBy(FakeSearchPathCatalogue.unquotedNameOf(statement));

            return { rows: found === null ? [] : found.columns.map((column) => ({ ...column })), affectedCount: null };
        }

        return null;
    }

    private relationRowFor(statement: CompiledStatement): Record<string, string | number | readonly string[] | null>
    {
        const usableSchemas = this.usableSchemas();
        const creationSchema = usableSchemas[0] ?? null;
        const found = this.reachedBy(FakeSearchPathCatalogue.unquotedNameOf(statement));

        return {
            creation_schema: creationSchema,
            found_schema: found?.schemaName ?? null,
            relation_kind: found === null ? null : found.relationKind ?? "r",
            found_position: found === null ? null : usableSchemas.indexOf(found.schemaName) + 1,
            creation_position: creationSchema === null ? null : 1,
            search_path_setting: this.searchPath.map((schemaName) => FakeSearchPathCatalogue.settingFormOf(schemaName)).join(", "),
            usable_schemas: usableSchemas,
        };
    }

    /** The schemas of the search path that exist, in its order and each once, as `current_schemas(false)` lists them. */
    private usableSchemas(): readonly string[]
    {
        return [...new Set(this.searchPath.filter((schemaName) => this.missingSchemas.includes(schemaName) === false))];
    }

    private reachedBy(tableName: string): FakeCatalogueRelation | null
    {
        for (const schemaName of this.usableSchemas())
        {
            const relation = this.relations.find((candidate) => candidate.schemaName === schemaName && candidate.tableName === tableName);

            if (relation !== undefined)
            {
                return relation;
            }
        }

        return null;
    }

    /** A schema name as `current_setting('search_path')` writes it: in double quotes when it is not a plain lowercase name. */
    private static settingFormOf(schemaName: string): string
    {
        return /^[a-z_][a-z0-9_]*$/.test(schemaName) ? schemaName : `"${schemaName.replaceAll("\"", "\"\"")}"`;
    }

    /** The table name the statement asks about, which the inspector sends as a quoted identifier. */
    private static unquotedNameOf(statement: CompiledStatement): string
    {
        const quotedName = String(statement.parameters[0]);

        return quotedName.slice(1, -1).replaceAll("\"\"", "\"");
    }
}
