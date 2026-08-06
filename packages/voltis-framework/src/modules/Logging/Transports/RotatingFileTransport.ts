import { rename, stat } from "node:fs/promises";
import { renameSync, statSync } from "node:fs";
import { basename, dirname, extname, join as joinPath } from "node:path";

import { Clock, Instant } from "voltis/datetime";

import { AbstractTransport } from "@voltis/modules/Logging/Transports/AbstractTransport";
import type { AbstractTransportOptions } from "@voltis/modules/Logging/Transports/AbstractTransport";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import type { RotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";

export type RotatingFileTransportOptions = AbstractTransportOptions & {
    readonly absolutePath: string;
    readonly rotationStrategy: RotationStrategy;
};

/**
 * File transport that consults a {@link RotationStrategy} on every write to
 * decide whether the live file should roll over to a dated/sized archive.
 *
 * Composition rather than inheritance is used: this class drives a contained
 * {@link FileTransport} for the actual writing and only owns the rotation
 * decision + rename + cleanup logic. That keeps each class small and lets the
 * non-rotating `FileTransport` exist on its own for callers that opt out of
 * rotation.
 *
 * Rotation is **lazy**: it only happens on a write that the strategy says
 * crosses the boundary. There is no background timer or fs.watch — the cost
 * is one cheap `decide()` call per record.
 */
export class RotatingFileTransport extends AbstractTransport
{
    private readonly fileTransport: FileTransport;
    private readonly rotationStrategy: RotationStrategy;
    private readonly absolutePath: string;
    private bytesWrittenSinceOpen: number;
    private openTimestamp: Instant;

    public constructor(options: RotatingFileTransportOptions)
    {
        super(options);
        this.absolutePath = options.absolutePath;
        this.rotationStrategy = options.rotationStrategy;
        this.fileTransport = new FileTransport({
            absolutePath: options.absolutePath,
            formatter: options.formatter,
            ...(options.minimumLevel !== undefined ? { minimumLevel: options.minimumLevel } : {}),
            ...(options.bubble !== undefined ? { bubble: options.bubble } : {}),
        });
        // Start the byte counter at the current file size so the size-based
        // strategy correctly accounts for content written by previous process runs.
        this.bytesWrittenSinceOpen = this.readExistingFileSizeOrZero();
        this.openTimestamp = Clock.now();
    }

    /** The live file's absolute path — same contract as {@link FileTransport.path}. */
    public get path(): string
    {
        return this.absolutePath;
    }

    public override async flush(): Promise<void>
    {
        await this.fileTransport.flush();
    }

    public override async close(): Promise<void>
    {
        await this.fileTransport.close();
    }

    protected override async writeFormattedRecord(record: LogRecord, formattedLine: string): Promise<void>
    {
        await this.maybeRotateBeforeWrite(record);
        await this.fileTransport.appendLine(formattedLine);
        this.bytesWrittenSinceOpen += Buffer.byteLength(`${formattedLine}\n`, "utf8");
    }

    protected override writeFormattedRecordSync(record: LogRecord, formattedLine: string): void
    {
        this.maybeRotateBeforeWriteSync(record);
        this.fileTransport.appendLineSync(formattedLine);
        this.bytesWrittenSinceOpen += Buffer.byteLength(`${formattedLine}\n`, "utf8");
    }

    private async maybeRotateBeforeWrite(record: LogRecord): Promise<void>
    {
        const decision = this.rotationStrategy.decide(record, {
            absolutePath: this.absolutePath,
            bytesWrittenSinceOpen: this.bytesWrittenSinceOpen,
            openTimestamp: this.openTimestamp,
            currentTimestamp: Clock.now(),
        });

        if (!decision.shouldRotate)
        {
            return;
        }

        await this.fileTransport.closeWriterForRotation();

        if (decision.archivePath !== null && await this.fileExists(this.absolutePath))
        {
            const uniqueArchivePath = await this.resolveUniqueArchivePath(decision.archivePath);
            await rename(this.absolutePath, uniqueArchivePath);
        }

        this.bytesWrittenSinceOpen = 0;
        this.openTimestamp = Clock.now();

        await this.rotationStrategy.afterRotation({
            absolutePath: this.absolutePath,
            bytesWrittenSinceOpen: 0,
            openTimestamp: this.openTimestamp,
            currentTimestamp: this.openTimestamp,
        });
    }

    private maybeRotateBeforeWriteSync(record: LogRecord): void
    {
        const decision = this.rotationStrategy.decide(record, {
            absolutePath: this.absolutePath,
            bytesWrittenSinceOpen: this.bytesWrittenSinceOpen,
            openTimestamp: this.openTimestamp,
            currentTimestamp: Clock.now(),
        });

        if (!decision.shouldRotate)
        {
            return;
        }

        this.fileTransport.closeWriterForRotationSync();

        if (decision.archivePath !== null && this.fileExistsSync(this.absolutePath))
        {
            const uniqueArchivePath = this.resolveUniqueArchivePathSync(decision.archivePath);
            renameSync(this.absolutePath, uniqueArchivePath);
        }

        this.bytesWrittenSinceOpen = 0;
        this.openTimestamp = Clock.now();

        // afterRotation is async (pruning); for the sync escape hatch we must
        // not await — but the returned promise must be rejection-handled so a
        // failed prune never becomes an unhandled rejection on modern runtimes.
        this.scheduleAfterRotationFollowingSyncRotation();
    }

    /**
     * Runs {@link RotationStrategy.afterRotation} without blocking the sync
     * write path. Failures are logged once; pruning can run again on the next
     * async rotation.
     */
    private scheduleAfterRotationFollowingSyncRotation(): void
    {
        void this.rotationStrategy.afterRotation({
            absolutePath: this.absolutePath,
            bytesWrittenSinceOpen: 0,
            openTimestamp: this.openTimestamp,
            currentTimestamp: this.openTimestamp,
        }).catch((error: unknown) => {
            // eslint-disable-next-line no-console
            console.error(
                "[Voltis][Logging] afterRotation failed after sync rotation — pruning may be deferred until the next async write.",
                error
            );
        });
    }

    private async resolveUniqueArchivePath(candidateArchivePath: string): Promise<string>
    {
        let path = candidateArchivePath;
        let counter = 0;

        while (await this.fileExists(path))
        {
            counter += 1;
            path = this.appendCounterBeforeExtension(candidateArchivePath, counter);
        }

        return path;
    }

    private resolveUniqueArchivePathSync(candidateArchivePath: string): string
    {
        let path = candidateArchivePath;
        let counter = 0;

        while (this.fileExistsSync(path))
        {
            counter += 1;
            path = this.appendCounterBeforeExtension(candidateArchivePath, counter);
        }

        return path;
    }

    private appendCounterBeforeExtension(absolutePath: string, counter: number): string
    {
        const extension = extname(absolutePath);
        const directory = dirname(absolutePath);
        const baseWithoutExtension = basename(absolutePath, extension);

        return joinPath(directory, `${baseWithoutExtension}-${counter}${extension}`);
    }

    private async fileExists(absolutePath: string): Promise<boolean>
    {
        try
        {
            await stat(absolutePath);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private fileExistsSync(absolutePath: string): boolean
    {
        try
        {
            statSync(absolutePath);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private readExistingFileSizeOrZero(): number
    {
        try
        {
            return statSync(this.absolutePath).size;
        }
        catch
        {
            return 0;
        }
    }
}
