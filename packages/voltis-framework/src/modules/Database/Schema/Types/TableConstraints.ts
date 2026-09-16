import type { ResolvedCheckConstraint } from "@voltis/modules/Database/Schema/Types/ResolvedCheckConstraint";
import type { ResolvedForeignKey } from "@voltis/modules/Database/Schema/Types/ResolvedForeignKey";
import type { ResolvedIndex } from "@voltis/modules/Database/Schema/Types/ResolvedIndex";
import type { ResolvedUniqueConstraint } from "@voltis/modules/Database/Schema/Types/ResolvedUniqueConstraint";

/**
 * The indexes and constraints a table carries beyond its columns and
 * primary key, every one resolved to plain data.
 */
export type TableConstraints = {
    readonly indexes: readonly ResolvedIndex[];
    readonly uniqueConstraints: readonly ResolvedUniqueConstraint[];
    readonly checkConstraints: readonly ResolvedCheckConstraint[];
    readonly foreignKeys: readonly ResolvedForeignKey[];
};
