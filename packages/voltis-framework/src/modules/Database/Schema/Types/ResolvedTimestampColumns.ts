/**
 * The two columns a table's `timestamps` option stamps, by property
 * name: the creation time, written once, by an INSERT, and the update
 * time, written by every write that changes the row.
 */
export type ResolvedTimestampColumns = {
    readonly createdAt: string;
    readonly updatedAt: string;
};
