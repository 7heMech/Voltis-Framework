import type { IdentityGeneration } from "#voltis/modules/Database/Types/IdentityGeneration";

/**
 * The argument of `.identity(options)`: how the sequence fills the
 * column. Omitted, the column is generated always.
 */
export type IdentityColumnOptions = {
    readonly generation?: IdentityGeneration;
};
