/**
 * How a statement treats the retired rows of a table declaring the
 * `softDeletes` option.
 */
export const SoftDeleteMode = {
    /** Retired rows are hidden: the default for every read. */
    Live: "live",
    /** Retired rows are read like any other: `withTrashed()`. */
    WithTrashed: "with-trashed",
    /** Only retired rows are read: `onlyTrashed()`. */
    OnlyTrashed: "only-trashed",
} as const;

export type SoftDeleteMode = typeof SoftDeleteMode[keyof typeof SoftDeleteMode];
