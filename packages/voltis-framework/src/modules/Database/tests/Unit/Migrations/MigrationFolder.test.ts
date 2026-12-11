import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { MigrationFolder } from "#voltis/modules/Database/Migrations/MigrationFolder";
import type { MigrationFile } from "#voltis/modules/Database/Migrations/Types/MigrationFile";
import type { MigrationListing } from "#voltis/modules/Database/Migrations/Types/MigrationListing";

/**
 * How `db:migrate`, the basic migration support the MVP ships, reads an
 * app's `database/migrations/` folder. The order the migrations run in
 * is the order this lists them, so it must be the order of their
 * numbers, never of their names alone. A `.sql` file named any other way
 * is refused, naming it, so a migration is never skipped without a word;
 * and a migration that is empty, not UTF-8 or reached through a symbolic
 * link is reported, never run.
 */

let applicationRoot: string;

beforeEach(async () => {
    applicationRoot = await mkdtemp(joinPath(tmpdir(), "voltis-migrations-"));
});

afterEach(async () => {
    await rm(applicationRoot, { recursive: true, force: true });
});

async function writeFixtureFile(relativePath: string, contents: string | Uint8Array): Promise<string>
{
    const absolutePath = joinPath(applicationRoot, relativePath);

    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents);

    return absolutePath;
}

/** The migrations a listing holds, failing the case when it holds none. */
function migrationsOf(listing: MigrationListing): readonly MigrationFile[]
{
    if (listing.outcome !== "listed")
    {
        throw new Error(`Expected the folder to be listed, but it was '${listing.outcome}'.`);
    }

    return listing.migrations;
}

function namesOf(migrations: readonly MigrationFile[]): readonly string[]
{
    const names: string[] = [];

    for (const migration of migrations)
    {
        names.push(migration.name);
    }

    return names;
}

describe("MigrationFolder", () => {
    describe("list()", () => {
        test("an app with no database/migrations/ folder has no folder, rather than an empty list", async () => {
            expect(await new MigrationFolder(applicationRoot).list()).toEqual({ outcome: "no-folder" });
        });

        test("a file where the folder should be is not a folder of migrations", async () => {
            await writeFixtureFile("database/migrations", "not a folder");

            expect(await new MigrationFolder(applicationRoot).list()).toEqual({ outcome: "no-folder" });
        });

        test("an empty folder lists no migrations", async () => {
            await mkdir(joinPath(applicationRoot, "database/migrations"), { recursive: true });

            expect(await new MigrationFolder(applicationRoot).list()).toEqual({ outcome: "listed", migrations: [] });
        });

        test("migrations run in the order of their numbers, so 2_ comes before 10_ though its name sorts after it", async () => {
            await writeFixtureFile("database/migrations/10_add_index.sql", "select 10;");
            await writeFixtureFile("database/migrations/2_add_column.sql", "select 2;");
            await writeFixtureFile("database/migrations/1_create_table.sql", "select 1;");

            const migrations = migrationsOf(await new MigrationFolder(applicationRoot).list());

            expect(namesOf(migrations)).toEqual(["1_create_table.sql", "2_add_column.sql", "10_add_index.sql"]);
            expect(migrations[2]?.sequenceNumber).toBe(10);
            expect(migrations[2]?.path).toBe(joinPath(applicationRoot, "database/migrations/10_add_index.sql"));
        });

        test("two migrations with one number, from two branches, run in the order of their names", async () => {
            await writeFixtureFile("database/migrations/0015_add_tags.sql", "select 'tags';");
            await writeFixtureFile("database/migrations/0015_add_archived_at.sql", "select 'archived';");
            await writeFixtureFile("database/migrations/0014_create_posts.sql", "select 'posts';");

            const migrations = migrationsOf(await new MigrationFolder(applicationRoot).list());

            expect(namesOf(migrations)).toEqual(["0014_create_posts.sql", "0015_add_archived_at.sql", "0015_add_tags.sql"]);
        });

        test("files that are not .sql, dotfiles and migrations in a nested folder are left out", async () => {
            await writeFixtureFile("database/migrations/0001_create_posts.sql", "select 1;");
            await writeFixtureFile("database/migrations/README.md", "# Migrations");
            await writeFixtureFile("database/migrations/.0002_hidden.sql", "select 2;");
            await writeFixtureFile("database/migrations/archive/0003_old.sql", "select 3;");

            const migrations = migrationsOf(await new MigrationFolder(applicationRoot).list());

            expect(namesOf(migrations)).toEqual(["0001_create_posts.sql"]);
        });

        test("a .sql file named any other way is refused, naming every such file, and no migration is listed", async () => {
            await writeFixtureFile("database/migrations/0001_create_posts.sql", "select 1;");
            await writeFixtureFile("database/migrations/create_tags.sql", "select 2;");
            await writeFixtureFile("database/migrations/0003 add column.sql", "select 3;");
            await writeFixtureFile("database/migrations/0004_.sql", "select 4;");

            expect(await new MigrationFolder(applicationRoot).list()).toEqual({
                outcome: "misnamed",
                fileNames: ["0003 add column.sql", "0004_.sql", "create_tags.sql"],
            });
        });

        test("a number too large to hold exactly is refused rather than ordered by a rounded value", async () => {
            await writeFixtureFile("database/migrations/99999999999999999999_huge.sql", "select 1;");

            expect(await new MigrationFolder(applicationRoot).list()).toEqual({
                outcome: "misnamed",
                fileNames: ["99999999999999999999_huge.sql"],
            });
        });

        test("a file name holding a control character is refused like any other misnamed file", async () => {
            await writeFixtureFile("database/migrations/0001_bad\x1B[31m.sql", "select 1;");

            const listing = await new MigrationFolder(applicationRoot).list();

            expect(listing).toEqual({ outcome: "misnamed", fileNames: ["0001_bad\x1B[31m.sql"] });
        });
    });

    describe("read()", () => {
        test("a migration's text is read as UTF-8, with a byte order mark left out", async () => {
            await writeFixtureFile("database/migrations/0001_create_posts.sql", "\uFEFFcreate table posts (title text default '🙂');");
            const [migration] = migrationsOf(await new MigrationFolder(applicationRoot).list());

            expect(await new MigrationFolder(applicationRoot).read(migration!)).toEqual({
                outcome: "read",
                sql: "create table posts (title text default '🙂');",
            });
        });

        test("a migration holding only whitespace is empty", async () => {
            await writeFixtureFile("database/migrations/0001_create_posts.sql", " \n\t\n");
            const [migration] = migrationsOf(await new MigrationFolder(applicationRoot).list());

            expect(await new MigrationFolder(applicationRoot).read(migration!)).toEqual({ outcome: "empty" });
        });

        test("a migration whose bytes are not UTF-8 is refused rather than repaired", async () => {
            await writeFixtureFile("database/migrations/0001_create_posts.sql", new Uint8Array([0x73, 0x65, 0x6C, 0xFF, 0xFE]));
            const [migration] = migrationsOf(await new MigrationFolder(applicationRoot).list());

            expect(await new MigrationFolder(applicationRoot).read(migration!)).toEqual({ outcome: "not-utf-8" });
        });

        test("a migration removed after the folder was listed is missing", async () => {
            const migrationPath = await writeFixtureFile("database/migrations/0001_create_posts.sql", "select 1;");
            const [migration] = migrationsOf(await new MigrationFolder(applicationRoot).list());

            await rm(migrationPath);

            expect(await new MigrationFolder(applicationRoot).read(migration!)).toEqual({ outcome: "missing" });
        });

        test("a migration reached through a symbolic link is never read", async () => {
            const targetPath = await writeFixtureFile("elsewhere/secret.sql", "drop table users;");
            const linkPath = joinPath(applicationRoot, "database/migrations/0001_linked.sql");

            await mkdir(dirnamePath(linkPath), { recursive: true });
            await symlink(targetPath, linkPath);

            const migration: MigrationFile = { name: "0001_linked.sql", sequenceNumber: 1, path: linkPath };

            expect(await new MigrationFolder(applicationRoot).read(migration)).toEqual({ outcome: "missing" });
        });
    });
});
