import type { CellType } from "#voltis/modules/Database/Schema/Types/CellType";
import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";

/** The select shape: every column, its cell type, `| null` when nullable. */
export type RowOf<Definitions extends ColumnDefinitions> = {
    readonly [Name in keyof Definitions]: CellType<Definitions[Name]["$state"]>;
};
