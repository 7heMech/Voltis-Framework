import { readdir, unlink } from "node:fs/promises";
import { basename, dirname, extname, join as joinPath } from "node:path";

import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import type {
    RotationContext,
    RotationDecision,
    RotationStrategy,
} from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";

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

    public decide(_record: LogRecord, context: RotationContext): RotationDecision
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

    private buildArchivePath(absolutePath: string, openTimestamp: Date): string
    {
        const directory = dirname(absolutePath);
        const extension = extname(absolutePath);
        const baseWithoutExtension = basename(absolutePath, extension);
        const dateSuffix = this.dayKey(openTimestamp);

        return joinPath(directory, `${baseWithoutExtension}-${dateSuffix}${extension}`);
    }

    private dayKey(timestamp: Date): string
    {
        const year = timestamp.getUTCFullYear().toString().padStart(4, "0");
        const month = (timestamp.getUTCMonth() + 1).toString().padStart(2, "0");
        const day = timestamp.getUTCDate().toString().padStart(2, "0");
        return `${year}-${month}-${day}`;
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
            `^${this.escapeForRegex(baseWithoutExtension)}-(\\d{4}-\\d{2}-\\d{2})(?:-\\d+)?${this.escapeForRegex(extension)}$`,
            "u"
        );

        const directoryEntries = await readdir(directory);
        const matchedArchives: string[] = directoryEntries
            .filter((entry) => archivePattern.test(entry))
            .sort();

        const archivesToPrune = matchedArchives.slice(0, Math.max(0, matchedArchives.length - this.maxFiles));

        for (const archiveName of archivesToPrune)
        {
            await unlink(joinPath(directory, archiveName));
        }
    }

    private escapeForRegex(value: string): string
    {
        return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    }
}
