import type { MigrationFile } from "#voltis/modules/Database/Migrations/Types/MigrationFile";

/**
 * What `MigrationFolder.list()` found: no folder, files whose names are
 * not a migration's (none of the folder's migrations is listed then), or
 * the migrations in the order they run.
 */
export type MigrationListing =
    | { readonly outcome: "no-folder" }
    | { readonly outcome: "misnamed"; readonly fileNames: readonly string[] }
    | { readonly outcome: "listed"; readonly migrations: readonly MigrationFile[] };
