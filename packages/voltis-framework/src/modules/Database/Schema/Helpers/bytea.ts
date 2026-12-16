import { BinaryColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BinaryColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/** A `bytea` column; the cell type is `Uint8Array`, equality only. */
export function bytea(columnName?: string): BinaryColumnDefinition<Fresh<Uint8Array>>
{
    return new BinaryColumnDefinition({ columnName: columnName ?? null });
}
