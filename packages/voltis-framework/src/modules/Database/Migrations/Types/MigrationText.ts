/**
 * What `MigrationFolder.read()` found at a migration's path: its SQL, or
 * why it cannot be run. `missing` covers a file removed since the folder
 * was listed and a symbolic link, which is never read.
 */
export type MigrationText =
    | { readonly outcome: "read"; readonly sql: string }
    | { readonly outcome: "empty" }
    | { readonly outcome: "missing" }
    | { readonly outcome: "not-utf-8" };
