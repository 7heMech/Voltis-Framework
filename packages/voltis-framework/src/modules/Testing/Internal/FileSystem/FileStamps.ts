import { lstatSync, utimesSync } from "node:fs";

import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * What a suite reads or sets of a file on disk to tell files apart and to
 * stand in for time passing: its identity, and its modification time.
 * Shared by the suites that test log rotation across processes, which tell
 * a live file from its archive by identity and age a file by its time.
 */
export class FileStamps
{
    public static readonly displayName: string = "FileStamps";

    /**
     * The device and inode of the file at `path`, as one comparable text,
     * read as bigints so two inode numbers past 2^53 never compare equal.
     * A symbolic link answers its own identity, not its target's.
     */
    public static identityOf(path: string): string
    {
        const stats = lstatSync(path, { bigint: true });

        return `${stats.dev}:${stats.ino}`;
    }

    /** Sets the file's access and modification times to `modifiedAt`. */
    public static setModifiedAt(path: string, modifiedAt: Instant): void
    {
        const epochSeconds = modifiedAt.toEpochMilliseconds() / 1000;

        utimesSync(path, epochSeconds, epochSeconds);
    }
}
