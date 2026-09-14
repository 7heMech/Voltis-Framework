import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";

/** The update shape: every column optional. */
export type UpdateOf<Definitions extends ColumnDefinitions> = {
    readonly [Name in keyof Definitions]?: CellType<Definitions[Name]["$state"]>;
};
