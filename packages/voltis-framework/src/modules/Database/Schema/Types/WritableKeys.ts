import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";

/**
 * The property names a write may name: every declared column except
 * one whose `generated` state flag is true — a column the database
 * computes. Those keys leave the insert and update shapes entirely,
 * never merely optional, so a write that names one is a type error at
 * the call; `$row` keeps every column, because a read hands the
 * computed value back.
 */
export type WritableKeys<Definitions extends ColumnDefinitions> = {
    [Name in keyof Definitions]: Definitions[Name]["$state"]["generated"] extends true ? never : Name;
}[keyof Definitions];
