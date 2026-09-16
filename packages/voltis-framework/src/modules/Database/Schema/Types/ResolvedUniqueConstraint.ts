import type { ConstraintColumn } from "@voltis/modules/Database/Schema/Types/ConstraintColumn";

/** A unique constraint as the table recorded it. */
export type ResolvedUniqueConstraint = {
    readonly name: string;
    readonly columns: readonly ConstraintColumn[];
    readonly nullsAreNotDistinct: boolean;
};
