/**
 * What `MigrationRunner.run()` did with one migration: ran it and
 * recorded it, or found it recorded by another run on the same database
 * once it held the record table's lock, and ran nothing.
 */
export type MigrationRunOutcome =
    | { readonly outcome: "ran" }
    | { readonly outcome: "already-ran" };
