import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ScriptableQueryResult } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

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
 * existing, and which holds `relations`: a name reaches the first relation
 * of that name in the search path's order, and an install creates in the
 * first schema the path names. An empty search path has no schema to
 * create in.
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
        private readonly searchPath: readonly string[] = ["public"]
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

    private relationRowFor(statement: CompiledStatement): Record<string, string | number | null>
    {
        const creationSchema = this.searchPath[0] ?? null;
        const found = this.reachedBy(FakeSearchPathCatalogue.unquotedNameOf(statement));

        return {
            creation_schema: creationSchema,
            found_schema: found?.schemaName ?? null,
            relation_kind: found === null ? null : found.relationKind ?? "r",
            found_position: found === null ? null : this.searchPath.indexOf(found.schemaName) + 1,
            creation_position: creationSchema === null ? null : 1,
        };
    }

    private reachedBy(tableName: string): FakeCatalogueRelation | null
    {
        for (const schemaName of this.searchPath)
        {
            const relation = this.relations.find((candidate) => candidate.schemaName === schemaName && candidate.tableName === tableName);

            if (relation !== undefined)
            {
                return relation;
            }
        }

        return null;
    }

    /** The table name the statement asks about, which the inspector sends as a quoted identifier. */
    private static unquotedNameOf(statement: CompiledStatement): string
    {
        const quotedName = String(statement.parameters[0]);

        return quotedName.slice(1, -1).replaceAll("\"\"", "\"");
    }
}
