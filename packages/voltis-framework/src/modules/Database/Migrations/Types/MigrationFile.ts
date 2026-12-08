/** One of an app's migrations in `database/migrations/`, as `MigrationFolder` lists it. */
export type MigrationFile = {
    /** The file's name, such as `0001_create_posts.sql`, which is what the record table keeps. */
    readonly name: string;

    /** The number the name starts with, which orders the migrations. */
    readonly sequenceNumber: number;

    /** The file's absolute path. */
    readonly path: string;
};
