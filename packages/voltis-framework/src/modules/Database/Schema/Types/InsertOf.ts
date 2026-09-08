import type { CellType } from "@voltis/modules/Database/Schema/Types/CellType";
import type { ColumnDefinitions } from "@voltis/modules/Database/Schema/Types/ColumnDefinitions";

/** The property names an insert MUST supply: neither nullable, nor defaulted, nor serial. */
export type RequiredInsertKeys<Definitions extends ColumnDefinitions> = {
    [Name in keyof Definitions]: Definitions[Name]["$state"]["hasDefault"] extends true
        ? never
        : Definitions[Name]["$state"]["nullable"] extends true
            ? never
            : Name;
}[keyof Definitions];

/**
 * The insert shape: required keys for the columns the database cannot
 * fill in, every other key optional. Under `exactOptionalPropertyTypes`
 * an `undefined` value is rejected at the call site — the foundation's
 * "undefined is never a value" rule, enforced before the compiler sees
 * it.
 */
export type InsertOf<Definitions extends ColumnDefinitions> =
    & { readonly [Name in RequiredInsertKeys<Definitions>]: Definitions[Name]["$state"]["type"] }
    & { readonly [Name in Exclude<keyof Definitions, RequiredInsertKeys<Definitions>>]?: CellType<Definitions[Name]["$state"]> };
