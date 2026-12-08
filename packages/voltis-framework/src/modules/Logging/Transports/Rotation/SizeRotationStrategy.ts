import { readdir, unlink } from "node:fs/promises";
import { basename, dirname, extname, join as joinPath } from "node:path";

import type { Instant } from "voltis/datetime";

import type { WrittenLogRecord } from "@voltis/modules/Logging/LogRecord";
import type {
    RotationContext,
    RotationDecision,
    RotationStrategy,
} from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import { escapeRegularExpression } from "@voltis/modules/Logging/Transports/Rotation/escapeRegularExpression";
import { fileSystemErrorCodeOf } from "@voltis/modules/Logging/Transports/Rotation/fileSystemErrorCodeOf";

export type SizeRotationStrategyOptions = {
    /**
     * Rotate when the live file grows beyond this many bytes. Required.
     */
    readonly maxBytes: number;
    /**
     * Number of archive files to retain. Older archives beyond this count are
     * pruned after each rotation. Omit to use the default of 5.
     *
     * Set to `0` to disable pruning entirely and keep every archive.
     */
    readonly maxFiles?: number;
};

/**
 * Rotates when the live file size crosses `maxBytes`.
 *
 * Archive naming uses an ISO-derived timestamp suffix including
 * milliseconds (e.g. `app-20260501T084201123Z.log`). This avoids the
 * rename-cascade required by indexed naming (`app.1.log → app.2.log → …`)
 * and gives each archive a naturally sortable name; the transport still
 * disambiguates if the destination path already exists.
 *
 * Pruning sorts archives lexicographically (which equals chronological order
 * for ISO timestamps) and removes everything beyond `maxFiles`.
 */
export class SizeRotationStrategy implements RotationStrategy
{
    private static readonly DEFAULT_MAX_FILES = 5;

    private readonly maxBytes: number;
    private readonly maxFiles: number;

    public constructor(options: SizeRotationStrategyOptions)
    {
        this.maxBytes = options.maxBytes;
        this.maxFiles = options.maxFiles ?? SizeRotationStrategy.DEFAULT_MAX_FILES;
    }

    public decide(_record: WrittenLogRecord, context: RotationContext): RotationDecision
    {
        if (context.bytesWrittenSinceOpen < this.maxBytes)
        {
            return { shouldRotate: false, archivePath: null };
        }

        const archivePath = this.buildArchivePath(context.absolutePath, context.currentTimestamp);

        return { shouldRotate: true, archivePath: archivePath };
    }

    public async afterRotation(context: RotationContext): Promise<void>
    {
        await this.pruneOverflowArchives(context.absolutePath);
    }

    private buildArchivePath(absolutePath: string, currentTimestamp: Instant): string
    {
        const directory = dirname(absolutePath);
        const extension = extname(absolutePath);
        const baseWithoutExtension = basename(absolutePath, extension);
        const timestampSuffix = this.compactIsoTimestamp(currentTimestamp);

        return joinPath(directory, `${baseWithoutExtension}-${timestampSuffix}${extension}`);
    }

    private compactIsoTimestamp(timestamp: Instant): string
    {
        // Strip separators only — keep milliseconds:
        //   2026-05-01T08:42:01.123Z -> 20260501T084201123Z.
        //
        // Precision is pinned explicitly here so the strategy works
        // identically regardless of the userland `datetime.iso.precision`
        // setting — archive filenames must always include the
        // millisecond field to guarantee uniqueness across rotations
        // that fire within the same second.
        return timestamp.toIso({ precision: "milliseconds" }).replace(/[-:.]/gu, "");
    }

    private async pruneOverflowArchives(absolutePath: string): Promise<void>
    {
        if (this.maxFiles === 0)
        {
            return;
        }

        const directory = dirname(absolutePath);
        const extension = extname(absolutePath);
        const baseWithoutExtension = basename(absolutePath, extension);
        const timestampPart = "(\\d{8}T(?:\\d{6}Z|\\d{9}Z))";
        const archivePattern = new RegExp(
            `^${escapeRegularExpression(baseWithoutExtension)}-${timestampPart}(?:-\\d+)?${escapeRegularExpression(extension)}$`,
            "u"
        );

        const directoryEntries = await readdir(directory);
        const matchedArchives = directoryEntries
            .filter((entry) => archivePattern.test(entry))
            .sort();

        const archivesToPrune = matchedArchives.slice(0, Math.max(0, matchedArchives.length - this.maxFiles));

        for (const archiveName of archivesToPrune)
        {
            await this.removeArchive(joinPath(directory, archiveName));
        }
    }

    /**
     * Another process sharing the log may have pruned the same archive
     * first, which leaves nothing to remove.
     */
    private async removeArchive(archivePath: string): Promise<void>
    {
        try
        {
            await unlink(archivePath);
        }
        catch (unlinkFailure)
        {
            if (fileSystemErrorCodeOf(unlinkFailure) !== "ENOENT")
            {
                throw unlinkFailure;
            }
        }
    }
}
