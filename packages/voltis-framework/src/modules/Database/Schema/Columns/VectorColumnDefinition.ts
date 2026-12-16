import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { ScalarColumnDefinition } from "#voltis/modules/Database/Schema/ScalarColumnDefinition";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ColumnDefinitionPatch } from "#voltis/modules/Database/Schema/Types/ColumnDefinitionPatch";
import type { ColumnState } from "#voltis/modules/Database/Schema/Types/ColumnState";

/**
 * The pgvector family: the dimension count is validated at declaration
 * and on every bound value. The vector decode is the family's own, not
 * a modifier — the extension type has a per-database OID the driver
 * cannot pin, so every vector cell arrives as pgvector's text form and
 * is parsed to `readonly number[]` by the row decoder.
 */
export class VectorColumnDefinition<State extends ColumnState>
    extends ScalarColumnDefinition<State, "vector", "vector">
{
    public constructor(
        public readonly dimensions: number,
        patch: ColumnDefinitionPatch = {}
    )
    {
        super(ColumnFamily.Vector, "vector", { ...patch, declaredDecode: DeclaredDecode.Vector });

        if (Number.isSafeInteger(dimensions) === false || dimensions <= 0)
        {
            throw new SchemaDefinitionError(
                `vector() needs a positive integer dimension count — received ${String(dimensions)}`,
                { tableName: null, columnName: null }
            );
        }
    }

    protected override cloneWith(patch: ColumnDefinitionPatch): VectorColumnDefinition<State>
    {
        return new VectorColumnDefinition(this.dimensions, { ...this.currentPatch(), ...patch });
    }
}
