import { stat } from "node:fs/promises";
import { join as joinPath } from "node:path";
import type { MigrationFile } from "#voltis/modules/Database/Migrations/Types/MigrationFile";
import type { MigrationListing } from "#voltis/modules/Database/Migrations/Types/MigrationListing";
import type { MigrationText } from "#voltis/modules/Database/Migrations/Types/MigrationText";
import { LocalFile } from "#voltis/modules/Storage/LocalFile";

/**
 * The folder of an app's migrations, `database/migrations/` at the
 * app's root, as `db:migrate` reads it. It is the basic support the MVP
 * ships, plain SQL files run in order, and is replaced when full
 * migrations land.
 *
 * A migration is a file directly inside the folder whose name is a
 * number, an underscore and a description, ending in `.sql`, such as
 * `0001_create_posts.sql`. The migrations run in the order of their
 * numbers, and two with the same number in the order of their names. A
 * `.sql` file named any other way is refused rather than skipped, so a
 * migration that is named wrongly never goes unrun without a word. Files
 * of any other kind, such as a README, are left alone.
 */
export class MigrationFolder
{
    public static readonly displayName: string = "MigrationFolder";

    /** The folder's path from the app's root. */
    public static readonly RELATIVE_PATH: string = "database/migrations";

    private static readonly MIGRATION_NAME_PATTERN: RegExp = /^(?<sequenceNumber>[0-9]+)_[A-Za-z0-9_-]+\.sql$/u;

    /**
     * Files only, directly inside the folder, with no dotfile, and no
     * symbolic link followed. A link that is listed is refused when it
     * is read.
     */
    private static readonly SCAN_OPTIONS = {
        dot: false,
        followSymlinks: false,
        onlyFiles: true,
        absolute: false,
    } as const;

    /** The error codes the disk gives for a path that names no folder. */
    private static readonly NO_SUCH_FOLDER_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

    /** Fatal, so a migration that is not UTF-8 is refused rather than repaired with U+FFFD. */
    private static readonly UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });

    private readonly folderPath: string;

    public constructor(applicationBasePath: string)
    {
        this.folderPath = joinPath(applicationBasePath, MigrationFolder.RELATIVE_PATH);
    }

    public get path(): string
    {
        return this.folderPath;
    }

    public async list(): Promise<MigrationListing>
    {
        if (await this.folderExists() === false)
        {
            return { outcome: "no-folder" };
        }

        const migrations: MigrationFile[] = [];
        const misnamedFileNames: string[] = [];

        for (const fileName of new Bun.Glob("*.sql").scanSync({ cwd: this.folderPath, ...MigrationFolder.SCAN_OPTIONS }))
        {
            const sequenceNumber = MigrationFolder.sequenceNumberOf(fileName);

            if (sequenceNumber === null)
            {
                misnamedFileNames.push(fileName);
                continue;
            }

            migrations.push({ name: fileName, sequenceNumber, path: joinPath(this.folderPath, fileName) });
        }

        if (misnamedFileNames.length > 0)
        {
            return { outcome: "misnamed", fileNames: misnamedFileNames.sort() };
        }

        return { outcome: "listed", migrations: migrations.sort(MigrationFolder.compareRunOrder) };
    }

    /** A migration's SQL, read now, or why it cannot be run. */
    public async read(migration: MigrationFile): Promise<MigrationText>
    {
        const file = new LocalFile(migration.path);

        if ((await file.describe()).outcome === "missing")
        {
            return { outcome: "missing" };
        }

        const bytes = await file.bytes();
        let sql: string;

        try
        {
            sql = MigrationFolder.UTF8_DECODER.decode(bytes);
        }
        catch (decodeError)
        {
            if (decodeError instanceof TypeError)
            {
                return { outcome: "not-utf-8" };
            }

            throw decodeError;
        }

        if (sql.trim() === "")
        {
            return { outcome: "empty" };
        }

        return { outcome: "read", sql };
    }

    /** The number a migration's name starts with, or `null` for a name that is not a migration's. */
    private static sequenceNumberOf(fileName: string): number | null
    {
        const digits = MigrationFolder.MIGRATION_NAME_PATTERN.exec(fileName)?.groups?.["sequenceNumber"];

        if (digits === undefined)
        {
            return null;
        }

        const sequenceNumber = Number(digits);

        return Number.isSafeInteger(sequenceNumber) ? sequenceNumber : null;
    }

    private static compareRunOrder(first: MigrationFile, second: MigrationFile): number
    {
        if (first.sequenceNumber !== second.sequenceNumber)
        {
            return first.sequenceNumber - second.sequenceNumber;
        }

        if (first.name === second.name)
        {
            return 0;
        }

        return first.name < second.name ? -1 : 1;
    }

    private async folderExists(): Promise<boolean>
    {
        try
        {
            return (await stat(this.folderPath)).isDirectory();
        }
        catch (statusError)
        {
            const code = (statusError as { readonly code?: unknown } | null)?.code;

            if (typeof code === "string" && MigrationFolder.NO_SUCH_FOLDER_CODES.has(code))
            {
                return false;
            }

            throw statusError;
        }
    }
}
