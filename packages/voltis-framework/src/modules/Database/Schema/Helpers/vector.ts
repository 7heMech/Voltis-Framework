import { VectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/VectorColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A pgvector `vector(dimensions)` column; the cell type is `readonly number[]`, and the dimensions are checked on every bound value. */
export function vector(dimensions: number, columnName?: string): VectorColumnDefinition<Fresh<readonly number[]>>
{
    return new VectorColumnDefinition(dimensions, { columnName: columnName ?? null });
}
