import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";

/** One family per declared property — what a query's source records so a named query over it keeps every column's operator surface. */
export type TableFamilies<Definitions extends ColumnDefinitions> = {
    readonly [Name in keyof Definitions]: Definitions[Name]["$family"];
};
