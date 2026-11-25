/**
 * What the mail history's table looks like in the database:
 *
 * - `absent`: no table of that name.
 * - `installed`: the table has every column the history writes.
 * - `mismatched`: a table of that name lacks `missingColumns`.
 */
export type MailHistoryTableState =
    | { readonly state: "absent"; readonly tableName: string }
    | { readonly state: "installed"; readonly tableName: string }
    | { readonly state: "mismatched"; readonly tableName: string; readonly missingColumns: readonly string[] };
