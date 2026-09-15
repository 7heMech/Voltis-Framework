import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { WritableKeys } from "@voltis/modules/Database/Schema/Types/WritableKeys";

/** The update shape: every writable column optional; a generated column has no key. */
export type UpdateOf<Definitions extends ColumnDefinitions> = {
    readonly [Name in WritableKeys<Definitions>]?: CellType<Definitions[Name]["$state"]>;
};
