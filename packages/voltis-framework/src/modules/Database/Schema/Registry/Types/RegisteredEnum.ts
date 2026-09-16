import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { EnumColumnDefinition } from "@voltis/modules/Database/Schema/Columns/EnumColumnDefinition";
import type { EnumSite } from "@voltis/modules/Database/Schema/Registry/Types/EnumSite";

/**
 * One distinct enum declaration object as the registry holds it, with
 * the identity key of the type it names and every site it was reached
 * from. Two declaration objects naming one type are two entries, which
 * is what the validator compares.
 */
export type RegisteredEnum = {
    readonly definition: EnumColumnDefinition<ColumnState>;
    readonly identityKey: string;
    readonly sites: readonly EnumSite[];
};
