import { rename, stat } from "node:fs/promises";
import { renameSync, statSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { basename, dirname, extname, join as joinPath } from "node:path";

import { Clock, Instant } from "voltis/datetime";

import { AbstractTransport } from "@voltis/modules/Logging/Transports/AbstractTransport";
import type { AbstractTransportOptions } from "@voltis/modules/Logging/Transports/AbstractTransport";
import { FileTransport } from "@voltis/modules/Logging/Transports/FileTransport";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { fileSystemErrorCodeOf } from "@voltis/modules/Logging/Transports/Rotation/fileSystemErrorCodeOf";
import { RotationLock } from "@voltis/modules/Logging/Transports/Rotation/RotationLock";
import type {
    RotationContext,
    RotationDecision,
    RotationStrategy,
} from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import type {
    FileIdentity,
    LiveFileObservation,
    ObservedLiveFile,
} from "@voltis/modules/Logging/Transports/Types/LiveFileObservation";

export type RotatingFileTransportOptions = AbstractTransportOptions & {
    readonly absolutePath: string;
    readonly rotationStrategy: RotationStrategy;
};

/** What one check of the live file found, against what the transport knew. */
type LiveFileChange = {
    readonly isFirstCheck: boolean;

    /** The file at the path is not the one the transport last saw there. */
    readonly wasReplaced: boolean;

    /** The open stream writes to a file no longer at the path. */
    readonly isStreamStale: boolean;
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
 * crosses the boundary. There is no background timer or fs.watch.
 *
 * **Several processes can share one file** — a server and its queue workers
 * do — and each rotates it alone, so the transport coordinates them, on the
 * async path and the sync `fatal()` path alike, while the strategies' own
 * `decide()` stays a pure per-write decision:
 *
 * - **It checks the live file** at the first write, before any rotation,
 *   and otherwise at most once every {@link LIVE_FILE_CHECK_INTERVAL_MS}: the
 *   identity of the file at the path, its real size, which every process's
 *   writes add to, and its modification time.
 * - **It follows another process's rotation.** When its open stream writes
 *   to a file no longer at the path, renamed away by another process or by
 *   an external `logrotate`, it closes the stream, and the next write opens
 *   the live file. So it never goes on writing into an archive past the next
 *   check.
 * - **One rotation across all processes.** A process rotates only holding a
 *   {@link RotationLock} beside the log, and only after checking the file
 *   again under the lock: a file another process has already rotated is
 *   left alone. A process that finds the lock held waits for the holder, up
 *   to {@link ROTATION_ELSEWHERE_WAIT_MS} and once per lock, and then
 *   follows its rotation. So each crossing makes one archive, and the
 *   strategy's `maxFiles` keeps what it says.
 * - **The open time is the file's own.** At the first check, and when
 *   another process has replaced the file, an existing, non-empty file's
 *   modification time stands for when it was opened, unless it lies in the
 *   future, so a restart just after midnight does not carry yesterday's
 *   lines into today's archive.
 *
 * Writes stay `O_APPEND`, so processes never overwrite each other.
 */
export class RotatingFileTransport extends AbstractTransport
{
    /** The longest the write path goes without checking the live file again. */
    public static readonly LIVE_FILE_CHECK_INTERVAL_MS: number = 1000;

    /** How old a rotation lock may be before it is taken as a crashed holder's. */
    public static readonly STALE_ROTATION_LOCK_AGE_MS: number = 30_000;

    /**
     * How long a write waits for another process's rotation of the same file
     * to finish before writing anyway. A rotation is a rename and a prune, so
     * a lock held longer than this is stuck, and is not waited on again.
     */
    public static readonly ROTATION_ELSEWHERE_WAIT_MS: number = 250;

    private static readonly ROTATION_ELSEWHERE_POLL_MS: number = 10;

    private readonly fileTransport: FileTransport;
    private readonly rotationStrategy: RotationStrategy;
    private readonly absolutePath: string;
    private readonly rotationLockPath: string;
    private liveFile: LiveFileObservation = { state: "unobserved" };
    private lastCheckedLiveFileAtMs: number = 0;
    private bytesAppendedSinceCheck: number = 0;

    /**
     * When the lock this transport last gave up waiting on was taken, so a
     * stuck lock costs one wait.
     */
    private stuckLockHeldSince: number | null = null;

    public constructor(options: RotatingFileTransportOptions)
    {
        super(options);
        this.absolutePath = options.absolutePath;
        this.rotationLockPath = `${options.absolutePath}.rotating`;
        this.rotationStrategy = options.rotationStrategy;
        this.fileTransport = new FileTransport({
            absolutePath: options.absolutePath,
            formatter: options.formatter,
            ...(options.minimumLevel !== undefined ? { minimumLevel: options.minimumLevel } : {}),
            ...(options.bubble !== undefined ? { bubble: options.bubble } : {}),
        });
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
        if (this.isLiveFileCheckDue())
        {
            await this.checkLiveFile();
        }

        const decision = this.rotationStrategy.decide(record, this.rotationContext());

        if (decision.shouldRotate)
        {
            await this.rotate(decision);
        }

        await this.fileTransport.appendLine(formattedLine);
        this.bytesAppendedSinceCheck += Buffer.byteLength(`${formattedLine}\n`, "utf8");
    }

    protected override writeFormattedRecordSync(record: LogRecord, formattedLine: string): void
    {
        if (this.isLiveFileCheckDue())
        {
            this.checkLiveFileSync();
        }

        const decision = this.rotationStrategy.decide(record, this.rotationContext());

        if (decision.shouldRotate)
        {
            this.rotateSync(decision);
        }

        this.fileTransport.appendLineSync(formattedLine);
        this.bytesAppendedSinceCheck += Buffer.byteLength(`${formattedLine}\n`, "utf8");
    }

    private static identityOf(stats: BigIntStats): FileIdentity
    {
        return { device: stats.dev, inode: stats.ino };
    }

    private static isSameFile(left: FileIdentity, right: FileIdentity): boolean
    {
        return left.device === right.device && left.inode === right.inode;
    }

    private static observedFrom(stats: BigIntStats): ObservedLiveFile
    {
        return {
            identity: RotatingFileTransport.identityOf(stats),
            sizeBytes: Number(stats.size),
            modifiedAt: Instant.fromEpochMilliseconds(Number(stats.mtimeMs)),
        };
    }

    /** No file at the path, or the path's directory not made yet, means no live file. */
    private static isMissingFile(failure: unknown): boolean
    {
        const errorCode = fileSystemErrorCodeOf(failure);

        return errorCode === "ENOENT" || errorCode === "ENOTDIR";
    }

    private isLiveFileCheckDue(): boolean
    {
        return this.liveFile.state === "unobserved"
            || performance.now() - this.lastCheckedLiveFileAtMs >= RotatingFileTransport.LIVE_FILE_CHECK_INTERVAL_MS;
    }

    private rotationContext(): RotationContext
    {
        if (this.liveFile.state === "unobserved")
        {
            throw new Error("A rotating file transport decides only after it has checked its live file.");
        }

        return {
            absolutePath: this.absolutePath,
            bytesWrittenSinceOpen: (this.liveFile.file?.sizeBytes ?? 0) + this.bytesAppendedSinceCheck,
            openTimestamp: this.liveFile.openTimestamp,
            currentTimestamp: Clock.now(),
        };
    }

    /** True when another process changed the live file since the last check. */
    private async checkLiveFile(): Promise<boolean>
    {
        let observedFile: ObservedLiveFile | null;

        try
        {
            observedFile = RotatingFileTransport.observedFrom(await stat(this.absolutePath, { bigint: true }));
        }
        catch (statFailure)
        {
            if (RotatingFileTransport.isMissingFile(statFailure) === false)
            {
                throw statFailure;
            }

            observedFile = null;
        }

        const change = this.changeOf(observedFile);

        if (change.isStreamStale)
        {
            // The ending flushes what is buffered into the file it was
            // written for, which another process has made an archive.
            await this.fileTransport.closeWriterForRotation();
        }

        this.adopt(observedFile, change);

        return change.wasReplaced || change.isStreamStale;
    }

    /** The sync twin of {@link checkLiveFile}, for the `fatal()` path. */
    private checkLiveFileSync(): boolean
    {
        let observedFile: ObservedLiveFile | null;

        try
        {
            observedFile = RotatingFileTransport.observedFrom(statSync(this.absolutePath, { bigint: true }));
        }
        catch (statFailure)
        {
            if (RotatingFileTransport.isMissingFile(statFailure) === false)
            {
                throw statFailure;
            }

            observedFile = null;
        }

        const change = this.changeOf(observedFile);

        if (change.isStreamStale)
        {
            this.fileTransport.closeWriterForRotationSync();
        }

        this.adopt(observedFile, change);

        return change.wasReplaced || change.isStreamStale;
    }

    /**
     * A file the transport has only just created by writing to it is no
     * change: only a file replaced at the path, or a stream left writing to a
     * file moved away, is.
     */
    private changeOf(observedFile: ObservedLiveFile | null): LiveFileChange
    {
        const previous = this.liveFile;
        const streamIdentity = this.fileTransport.openStreamIdentity();
        const previousFile = previous.state === "observed" ? previous.file : null;

        return {
            isFirstCheck: previous.state === "unobserved",
            wasReplaced: previousFile !== null
                && (observedFile === null || RotatingFileTransport.isSameFile(previousFile.identity, observedFile.identity) === false),
            isStreamStale: streamIdentity !== null
                && (observedFile === null || RotatingFileTransport.isSameFile(streamIdentity, observedFile.identity) === false),
        };
    }

    private adopt(observedFile: ObservedLiveFile | null, change: LiveFileChange): void
    {
        const keepsOpenTimestamp = change.isFirstCheck === false
            && change.wasReplaced === false
            && change.isStreamStale === false
            && this.liveFile.state === "observed";

        this.liveFile = {
            state: "observed",
            file: observedFile,
            openTimestamp: keepsOpenTimestamp && this.liveFile.state === "observed"
                ? this.liveFile.openTimestamp
                : this.openTimestampOf(observedFile),
        };
        this.lastCheckedLiveFileAtMs = performance.now();
        this.bytesAppendedSinceCheck = 0;
    }

    /**
     * An existing, non-empty file was opened when it was last written;
     * anything else opens now. A modification time later than now means the
     * file system's clock and this process's disagree, and no file was opened
     * in the future, so the transport goes by its own clock.
     */
    private openTimestampOf(observedFile: ObservedLiveFile | null): Instant
    {
        const now = Clock.now();

        if (observedFile === null || observedFile.sizeBytes === 0)
        {
            return now;
        }

        return observedFile.modifiedAt.toEpochMilliseconds() <= now.toEpochMilliseconds() ? observedFile.modifiedAt : now;
    }

    private async rotate(decision: RotationDecision): Promise<void>
    {
        const lock = RotationLock.tryAcquire(this.rotationLockPath, RotatingFileTransport.STALE_ROTATION_LOCK_AGE_MS);

        // Another process is rotating the same file: wait for it, then follow
        // what it did, rather than write on into the file it is archiving.
        if (lock === null)
        {
            await this.waitForRotationElsewhere();
            await this.checkLiveFile();

            return;
        }

        try
        {
            // Another process rotated first: this file is not the one the
            // decision was about.
            if (await this.checkLiveFile())
            {
                return;
            }

            // Closing flushes the stream, so the file holds everything written
            // to it before it is archived.
            await this.fileTransport.closeWriterForRotation();

            if (decision.archivePath !== null)
            {
                await this.archiveLiveFile(decision.archivePath);
            }

            this.startFreshLiveFile();
            await this.runAfterRotation();
        }
        finally
        {
            lock.release();
        }
    }

    /**
     * Runs {@link RotationStrategy.afterRotation} (pruning) once the async
     * path has rotated. A failure is written to stderr and goes no further,
     * so the record whose write rotated the file is still written: pruning
     * is housekeeping, and its failure never loses a log line.
     */
    private async runAfterRotation(): Promise<void>
    {
        try
        {
            await this.rotationStrategy.afterRotation(this.rotationContext());
        }
        catch (afterRotationError)
        {
            RotatingFileTransport.reportAfterRotationFailure(afterRotationError);
        }
    }

    private rotateSync(decision: RotationDecision): void
    {
        const lock = RotationLock.tryAcquire(this.rotationLockPath, RotatingFileTransport.STALE_ROTATION_LOCK_AGE_MS);

        if (lock === null)
        {
            this.waitForRotationElsewhereSync();
            this.checkLiveFileSync();

            return;
        }

        try
        {
            if (this.checkLiveFileSync())
            {
                return;
            }

            this.fileTransport.closeWriterForRotationSync();

            if (decision.archivePath !== null)
            {
                this.archiveLiveFileSync(decision.archivePath);
            }

            this.startFreshLiveFile();
        }
        finally
        {
            lock.release();
        }

        // afterRotation is async (pruning); for the sync escape hatch we must
        // not await — but the returned promise must be rejection-handled so a
        // failed prune never becomes an unhandled rejection on modern runtimes.
        this.scheduleAfterRotationFollowingSyncRotation();
    }

    /**
     * Waits for another process's rotation, up to
     * {@link ROTATION_ELSEWHERE_WAIT_MS}, so this write follows the rotation
     * rather than landing in the file being archived.
     */
    private async waitForRotationElsewhere(): Promise<void>
    {
        const waitEndsAtMs = performance.now() + RotatingFileTransport.ROTATION_ELSEWHERE_WAIT_MS;
        let heldSince = RotationLock.heldSince(this.rotationLockPath);

        if (heldSince === this.stuckLockHeldSince)
        {
            return;
        }

        while (heldSince !== null && performance.now() < waitEndsAtMs)
        {
            await Bun.sleep(RotatingFileTransport.ROTATION_ELSEWHERE_POLL_MS);
            heldSince = RotationLock.heldSince(this.rotationLockPath);
        }

        this.stuckLockHeldSince = heldSince;
    }

    /** The sync twin of {@link waitForRotationElsewhere}, for the `fatal()` path. */
    private waitForRotationElsewhereSync(): void
    {
        const waitEndsAtMs = performance.now() + RotatingFileTransport.ROTATION_ELSEWHERE_WAIT_MS;
        let heldSince = RotationLock.heldSince(this.rotationLockPath);

        if (heldSince === this.stuckLockHeldSince)
        {
            return;
        }

        while (heldSince !== null && performance.now() < waitEndsAtMs)
        {
            Bun.sleepSync(RotatingFileTransport.ROTATION_ELSEWHERE_POLL_MS);
            heldSince = RotationLock.heldSince(this.rotationLockPath);
        }

        this.stuckLockHeldSince = heldSince;
    }

    /** No file is at the path now, and the next write opens one, today. */
    private startFreshLiveFile(): void
    {
        this.liveFile = { state: "observed", file: null, openTimestamp: Clock.now() };
        this.lastCheckedLiveFileAtMs = performance.now();
        this.bytesAppendedSinceCheck = 0;
    }

    /**
     * No live file yet, or one removed meanwhile, leaves nothing to archive.
     * The rename is tried rather than checked first, since a stream that has
     * not opened its file yet creates it only as it flushes.
     */
    private async archiveLiveFile(archivePath: string): Promise<void>
    {
        try
        {
            await rename(this.absolutePath, await this.resolveUniqueArchivePath(archivePath));
        }
        catch (renameFailure)
        {
            if (RotatingFileTransport.isMissingFile(renameFailure) === false)
            {
                throw renameFailure;
            }
        }
    }

    private archiveLiveFileSync(archivePath: string): void
    {
        try
        {
            renameSync(this.absolutePath, this.resolveUniqueArchivePathSync(archivePath));
        }
        catch (renameFailure)
        {
            if (RotatingFileTransport.isMissingFile(renameFailure) === false)
            {
                throw renameFailure;
            }
        }
    }

    /**
     * Runs {@link RotationStrategy.afterRotation} without blocking the sync
     * write path. A failure is written to stderr, as on the async path.
     */
    private scheduleAfterRotationFollowingSyncRotation(): void
    {
        void this.rotationStrategy.afterRotation(this.rotationContext()).catch(RotatingFileTransport.reportAfterRotationFailure);
    }

    /**
     * Writes a failed {@link RotationStrategy.afterRotation} to stderr: the
     * logger cannot log its own failure through itself. The archives it
     * would have removed stay until a later rotation prunes them.
     */
    private static reportAfterRotationFailure(afterRotationError: unknown): void
    {
        console.error(
            "[Voltis][Logging] Pruning the log archives after a rotation failed, so archives beyond the configured limit " +
            "stay on disk until a later rotation prunes them. The log line that caused the rotation was still written.",
            afterRotationError
        );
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
        catch (statFailure)
        {
            if (RotatingFileTransport.isMissingFile(statFailure))
            {
                return false;
            }

            throw statFailure;
        }
    }

    private fileExistsSync(absolutePath: string): boolean
    {
        try
        {
            statSync(absolutePath);

            return true;
        }
        catch (statFailure)
        {
            if (RotatingFileTransport.isMissingFile(statFailure))
            {
                return false;
            }

            throw statFailure;
        }
    }
}
