import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { ScalarColumnDefinition } from "#voltis/modules/Database/Schema/ScalarColumnDefinition";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitionPatch } from "#voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/** What distinguishes one full-text declaration from another beyond its SQL type. */
export type TsVectorColumnOptions = {
    /** The text search configuration a search string parses under; `null` leaves it to the session's `default_text_search_config`. */
    readonly textSearchConfiguration: string | null;
};

/**
 * The full-text family: `matches()`; the text form is never meant to
 * be read. `configuration(name)` pins the text search configuration a
 * search string parses under: without one, `matches(text)` parses
 * under the SESSION's `default_text_search_config`, which differs
 * between servers — so a column indexed under `'english'` declares it
 * once and every `matches()` over it agrees with the index.
 */
export class TsVectorColumnDefinition<State extends ColumnState>
    extends ScalarColumnDefinition<State, "fulltext", "tsvector">
{
    public readonly textSearchConfiguration: string | null;

    public constructor(options: TsVectorColumnOptions, patch: ColumnDefinitionPatch = {})
    {
        super(ColumnFamily.Fulltext, "tsvector", patch);
        this.textSearchConfiguration = options.textSearchConfiguration;
    }

    /** Pins the text search configuration (`'english'`, `'simple'`, …) every `matches(text)` over the column parses under. */
    public configuration(name: string): TsVectorColumnDefinition<State>
    {
        if (name.length === 0 || name.includes("\0"))
        {
            throw new SchemaDefinitionError(
                "configuration() takes a non-empty text search configuration name without NUL characters",
                { tableName: null, columnName: null }
            );
        }

        return new TsVectorColumnDefinition({ textSearchConfiguration: name }, this.currentPatch());
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): TsVectorColumnDefinition<State>
    {
        return new TsVectorColumnDefinition({ textSearchConfiguration: this.textSearchConfiguration }, { ...this.currentPatch(), ...patch });
    }
}
