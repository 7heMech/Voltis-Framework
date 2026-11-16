/**
 * What the session's table looks like in the database:
 *
 * - `absent`: no table of that name.
 * - `installed`: the table has every column the session writes, and its
 *   `user_id` column has the configured type.
 * - `mismatched`: a table of that name lacks `missingColumns`, or its
 *   `user_id` column has `userIdColumnType`, which the setting does not ask
 *   for (`null` when the column itself is missing).
 */
export type SessionTableState =
    | { readonly state: "absent"; readonly tableName: string }
    | { readonly state: "installed"; readonly tableName: string }
    | {
        readonly state: "mismatched";
        readonly tableName: string;
        readonly missingColumns: readonly string[];
        readonly userIdColumnType: string | null;
    };
