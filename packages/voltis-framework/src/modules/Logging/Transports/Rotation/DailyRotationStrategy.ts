import { readdir, unlink } from "node:fs/promises";
import { basename, dirname, extname, join as joinPath } from "node:path";

import type { IanaTimeZone, Instant } from "voltis/datetime";

import type { WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";
import type {
    RotationContext,
    RotationDecision,
    RotationStrategy,
} from "#voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import { escapeRegularExpression } from "#voltis/modules/Logging/Transports/Rotation/escapeRegularExpression";
import { fileSystemErrorCodeOf } from "#voltis/modules/Logging/Transports/Rotation/fileSystemErrorCodeOf";

const UTC_ZONE = "UTC" as IanaTimeZone;

export type DailyRotationStrategyOptions = {
    /**
     * Number of dated archive files to retain. Older archives beyond this
     * count are pruned after each rotation. Omit to use the default of 14.
     *
     * Set to `0` to disable pruning entirely and keep every archive.
     */
    readonly maxFiles?: number;
};

/**
 * Rotates the log file once per calendar day (UTC).
 *
 * Archive naming: `app.log` rotates to `app-YYYY-MM-DD.log`, where the date
 * is the day the file was *opened* (i.e. the day whose records it contains).
 * Pruning keeps the `maxFiles` newest archives by date in the filename.
 */
export class DailyRotationStrategy implements RotationStrategy
{
    private static readonly DEFAULT_MAX_FILES = 14;

    private readonly maxFiles: number;

    public constructor(options: DailyRotationStrategyOptions = {})
    {
        this.maxFiles = options.maxFiles ?? DailyRotationStrategy.DEFAULT_MAX_FILES;
    }

    public decide(_record: WrittenLogRecord, context: RotationContext): RotationDecision
    {
        const openDayKey = this.dayKey(context.openTimestamp);
        const currentDayKey = this.dayKey(context.currentTimestamp);

        if (openDayKey === currentDayKey)
        {
            return { shouldRotate: false, archivePath: null };
        }

        const archivePath = this.buildArchivePath(context.absolutePath, context.openTimestamp);

        return { shouldRotate: true, archivePath: archivePath };
    }

    public async afterRotation(context: RotationContext): Promise<void>
    {
        await this.pruneOldArchives(context.absolutePath);
    }

    private buildArchivePath(absolutePath: string, openTimestamp: Instant): string
    {
        const directory = dirname(absolutePath);
        const extension = extname(absolutePath);
        const baseWithoutExtension = basename(absolutePath, extension);
        const dateSuffix = this.dayKey(openTimestamp);

        return joinPath(directory, `${baseWithoutExtension}-${dateSuffix}${extension}`);
    }

    private dayKey(timestamp: Instant): string
    {
        // The archive filename uses UTC year/month/day so log rotation
        // boundaries don't drift with the operating-system timezone —
        // a server moved from UTC to BST still produces the same
        // archive names for the same instants.
        return timestamp.atZone(UTC_ZONE).date.toIso();
    }

    private async pruneOldArchives(absolutePath: string): Promise<void>
    {
        if (this.maxFiles === 0)
        {
            return;
        }

        const directory = dirname(absolutePath);
        const extension = extname(absolutePath);
        const baseWithoutExtension = basename(absolutePath, extension);
        const archivePattern = new RegExp(
            `^${escapeRegularExpression(baseWithoutExtension)}-(\\d{4}-\\d{2}-\\d{2})(?:-\\d+)?${escapeRegularExpression(extension)}$`,
            "u"
        );

        const directoryEntries = await readdir(directory);
        const matchedArchives: string[] = directoryEntries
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
