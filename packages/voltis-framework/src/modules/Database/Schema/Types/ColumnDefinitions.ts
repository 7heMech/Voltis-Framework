import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** The columns object `table()` takes: property name → declaration. */
export type ColumnDefinitions = Record<string, ColumnDefinition<ColumnState, ColumnFamily, string>>;
