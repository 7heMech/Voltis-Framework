import { rename, stat } from "node:fs/promises";
import { renameSync, statSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import { basename, dirname, extname, join as joinPath } from "node:path";

import { Clock, Instant } from "voltis/datetime";

import { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { RotationLockSetAsideError } from "#voltis/modules/Logging/Errors/RotationLockSetAsideError";
import { AbstractTransport } from "#voltis/modules/Logging/Transports/AbstractTransport";
import type { AbstractTransportOptions } from "#voltis/modules/Logging/Transports/AbstractTransport";
import { FileTransport } from "#voltis/modules/Logging/Transports/FileTransport";
import type { WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";
import { fileSystemErrorCodeOf } from "#voltis/modules/Logging/Transports/Rotation/fileSystemErrorCodeOf";
import { RotationLock } from "#voltis/modules/Logging/Transports/Rotation/RotationLock";
import type {
    RotationContext,
    RotationDecision,
    RotationStrategy,
} from "#voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import type {
    FileIdentity,
    LiveFileObservation,
    ObservedLiveFile,
    ObservedLiveFileState,
} from "#voltis/modules/Logging/Transports/Types/LiveFileObservation";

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
 * How one attempt at the rotation lock went: taken, held by another
 * process, or not taken because a stale entry at the lock path was moved
 * aside but could not be removed, which the attempt has already reported.
 */
type RotationLockAttempt =
    | { readonly outcome: "acquired"; readonly lock: RotationLock }
    | { readonly outcome: "held-elsewhere" }
    | { readonly outcome: "stale-entry-not-removed" };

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
 *   {@link RotationLock} beside the log, and only after looking at the file
 *   again under the lock and asking the strategy again, about the file as
 *   it is then: its real size, and its open time, read from the file itself
 *   unless the transport judged that time for this very file or its own
 *   lines already go to it. So a file another process has already rotated is
 *   left alone, and so is a fresh file another process has just rotated
 *   into, which a transport that last saw no file at the path cannot tell
 *   from one it created itself. A process that finds the lock held waits
 *   for the holder, up to {@link ROTATION_ELSEWHERE_WAIT_MS} and once per
 *   lock, then tries the lock again and decides the same way under it,
 *   which follows the holder's rotation; a lock still held after the wait
 *   is stuck, and the write goes on into the live file. So each crossing
 *   makes one archive, and the strategy's `maxFiles` keeps what it says.
 * - **The open time is the file's own.** At the first check, when another
 *   process has replaced the file, and under the lock for a file whose open
 *   time the transport has not judged and has not written to since, an
 *   existing, non-empty file's modification time stands for when it was
 *   opened, unless it lies in the future, so a restart just after midnight
 *   does not carry yesterday's lines into today's archive.
 * - **A stale entry at the lock path that cannot be removed**, such as a
 *   directory, is moved aside and reported on stderr, with where it now
 *   is, and the line is written without rotating. The lock path is free
 *   again, so the next write that needs a rotation makes it.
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
     * to finish before trying the lock again, and writing without rotating
     * when it is still held. A rotation is a rename and a prune, so a lock
     * held longer than this is stuck, and is not waited on again.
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
     * The file this transport's last sync write went to, read from the
     * descriptor it wrote with, as its stream tells it for the async path;
     * `null` before its first sync write.
     */
    private lastSyncWriteFile: FileIdentity | null = null;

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

    protected override async writeFormattedRecord(record: WrittenLogRecord, formattedLine: string): Promise<void>
    {
        if (this.isLiveFileCheckDue())
        {
            await this.checkLiveFile();
        }

        const decision = this.rotationStrategy.decide(record, this.rotationContext());

        if (decision.shouldRotate)
        {
            await this.rotate(record);
        }

        await this.fileTransport.appendLine(formattedLine);
        this.bytesAppendedSinceCheck += Buffer.byteLength(`${formattedLine}\n`, "utf8");
    }

    protected override writeFormattedRecordImmediately(
        record: WrittenLogRecord,
        formattedLine: string
    ): ImmediateWriteOutcome
    {
        if (this.isLiveFileCheckDue())
        {
            this.checkLiveFileSync();
        }

        const decision = this.rotationStrategy.decide(record, this.rotationContext());

        if (decision.shouldRotate)
        {
            this.rotateSync(record);
        }

        this.lastSyncWriteFile = this.fileTransport.appendLineSync(formattedLine);
        this.bytesAppendedSinceCheck += Buffer.byteLength(`${formattedLine}\n`, "utf8");

        // The line is appended to the live file before the write returns.
        return ImmediateWriteOutcome.Written;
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

    private observedLiveFile(): ObservedLiveFileState
    {
        if (this.liveFile.state === "unobserved")
        {
            throw new Error("A rotating file transport decides only after it has checked its live file.");
        }

        return this.liveFile;
    }

    private rotationContext(): RotationContext
    {
        const liveFile = this.observedLiveFile();

        return {
            absolutePath: this.absolutePath,
            bytesWrittenSinceOpen: (liveFile.file?.sizeBytes ?? 0) + this.bytesAppendedSinceCheck,
            openTimestamp: liveFile.openTimestamp,
            currentTimestamp: Clock.now(),
        };
    }

    /**
     * Asks the strategy about the live file as the look just made found it,
     * with {@link judgedContext}, and keeps the answer when no rotation is
     * due, so the next writes judge the file the same way rather than take
     * the lock again for it. A write whose decision was to rotate comes
     * through here before it goes on, whether it takes the lock or not, so
     * the transport never writes into a file found at the path by an open
     * time taken before that file was there: its own lines in the file would
     * then make that open time count as the file's.
     */
    private decideOnLiveFile(record: WrittenLogRecord, streamFile: FileIdentity | null): RotationDecision
    {
        const judgedContext = this.judgedContext(streamFile);
        const decision = this.rotationStrategy.decide(record, judgedContext);

        if (decision.shouldRotate === false)
        {
            this.adoptJudgedContext(judgedContext);
        }

        return decision;
    }

    /**
     * What the strategy decides by again after the look that follows any
     * rotation another process made: the live file as it is now, not as
     * this transport last knew it.
     *
     * The size is the file's real size, never this transport's own count,
     * which can hold bytes that went to a file since rotated away: counting
     * those is what would rotate a fresh file another process has just
     * rotated into.
     *
     * The open time is the transport's own when it was judged for this very
     * file, or when the transport's own lines already go to the file, as
     * `streamFile`, the file its stream had open, or the file its last sync
     * write went to shows: it wrote them there only after deciding, by that
     * same open time, that the file needed no rotation. Otherwise the open
     * time is read from the file, by {@link openTimestampOf}, since the file
     * may be one another process has just rotated into.
     */
    private judgedContext(streamFile: FileIdentity | null): RotationContext
    {
        const context = this.rotationContext();
        const file = this.observedLiveFile().file;

        if (file === null)
        {
            return context;
        }

        return {
            ...context,
            bytesWrittenSinceOpen: file.sizeBytes,
            openTimestamp: this.isOpenTimestampJudgedFor(file, streamFile) ? context.openTimestamp : this.openTimestampOf(file),
        };
    }

    private isOpenTimestampJudgedFor(file: ObservedLiveFile, streamFile: FileIdentity | null): boolean
    {
        const isThisFile = (knownFile: FileIdentity | null): boolean =>
            knownFile !== null && RotatingFileTransport.isSameFile(knownFile, file.identity);

        return isThisFile(streamFile)
            || isThisFile(this.lastSyncWriteFile)
            || isThisFile(this.observedLiveFile().openTimestampBelongsTo);
    }

    /** Keeps the open time the strategy was told, as judged for the file at the path. */
    private adoptJudgedContext(judgedContext: RotationContext): void
    {
        const liveFile = this.observedLiveFile();

        if (liveFile.file === null)
        {
            return;
        }

        this.liveFile = {
            ...liveFile,
            openTimestamp: judgedContext.openTimestamp,
            openTimestampBelongsTo: liveFile.file.identity,
        };
    }

    /**
     * Looks at the live file again and follows any change another process
     * made to it since the last look.
     */
    private async checkLiveFile(): Promise<void>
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
    }

    /** The sync twin of {@link checkLiveFile}, for the `fatal()` path. */
    private checkLiveFileSync(): void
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
    }

    /**
     * A file found where the transport last saw none is no change, since it
     * may be one the transport has only just created by writing to it: only
     * a file replaced at the path, or a stream left writing to a file moved
     * away, is. The decision under the rotation lock reads such a file's
     * open time from the file itself, since it may instead be one another
     * process has rotated into.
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
        const previous = this.liveFile;
        const keepsOpenTimestamp = change.isFirstCheck === false
            && change.wasReplaced === false
            && change.isStreamStale === false;

        if (keepsOpenTimestamp && previous.state === "observed")
        {
            this.liveFile = { ...previous, file: observedFile };
        }
        else
        {
            this.liveFile = {
                state: "observed",
                file: observedFile,
                openTimestamp: this.openTimestampOf(observedFile),
                openTimestampBelongsTo: observedFile?.identity ?? null,
            };
        }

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

    /**
     * Rotates the live file for the write of `record`, which the strategy
     * decided needs it, once this transport holds the rotation lock and the
     * strategy, asked again about the live file as it is then, still says so.
     */
    private async rotate(record: WrittenLogRecord): Promise<void>
    {
        let lockAttempt = this.attemptRotationLock();

        // Another process is rotating the same file: wait for it, then take
        // the lock and decide again, which follows what it did, rather than
        // write on into the file it is archiving.
        if (lockAttempt.outcome === "held-elsewhere")
        {
            await this.waitForRotationElsewhere();
            lockAttempt = this.attemptRotationLock();
        }

        // Still held after the wait, the holder being stuck, or not taken
        // at all: this write follows what the look can see and goes on into
        // the live file without rotating.
        if (lockAttempt.outcome !== "acquired")
        {
            await this.checkLiveFile();
            this.decideOnLiveFile(record, this.fileTransport.openStreamIdentity());

            return;
        }

        try
        {
            // Closing flushes the stream first, so this transport's own lines
            // are on disk, in the file they were written for, before the
            // look reads the live file's real size, and the file holds
            // everything written to it before it is archived. The next write
            // opens a stream again, whether or not the file is rotated.
            const streamFile = this.fileTransport.openStreamIdentity();

            await this.fileTransport.closeWriterForRotation();
            await this.checkLiveFile();

            const decision = this.decideOnLiveFile(record, streamFile);

            // Another process rotated first, or the file at the path is a
            // fresh one: the look has followed it, and it is written into.
            if (decision.shouldRotate === false)
            {
                return;
            }

            // Only a file the look found is archived: one that appears at the
            // path after the look is another process's, created just after
            // its own rotation.
            if (decision.archivePath !== null && this.observedLiveFile().file !== null)
            {
                await this.archiveLiveFile(decision.archivePath);
            }

            this.startFreshLiveFile();
            await this.runAfterRotation();
        }
        finally
        {
            lockAttempt.lock.release();
        }
    }

    /**
     * Tries the rotation lock once. A stale entry at the lock path that was
     * moved aside but could not be removed, such as a directory, is reported
     * on stderr, and the write goes on without rotating; the entry is no
     * longer at the lock path, so the next attempt can take the lock.
     */
    private attemptRotationLock(): RotationLockAttempt
    {
        try
        {
            const lock = RotationLock.tryAcquire(this.rotationLockPath, RotatingFileTransport.STALE_ROTATION_LOCK_AGE_MS);

            return lock === null ? { outcome: "held-elsewhere" } : { outcome: "acquired", lock: lock };
        }
        catch (lockFailure)
        {
            if (lockFailure instanceof RotationLockSetAsideError === false)
            {
                throw lockFailure;
            }

            RotatingFileTransport.reportStaleLockEntryNotRemoved(lockFailure);

            return { outcome: "stale-entry-not-removed" };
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

    /** The sync twin of {@link rotate}, for the `fatal()` path. */
    private rotateSync(record: WrittenLogRecord): void
    {
        let lockAttempt = this.attemptRotationLock();

        if (lockAttempt.outcome === "held-elsewhere")
        {
            this.waitForRotationElsewhereSync();
            lockAttempt = this.attemptRotationLock();
        }

        if (lockAttempt.outcome !== "acquired")
        {
            this.checkLiveFileSync();
            this.decideOnLiveFile(record, this.fileTransport.openStreamIdentity());

            return;
        }

        try
        {
            // The sync path cannot wait for the stream to flush, so lines
            // still buffered in it are not in the real size the strategy is
            // told; the look closes a stream left writing to a file another
            // process rotated away, so one still open writes to the live
            // file, or has not told which file it opened yet.
            this.checkLiveFileSync();

            const decision = this.decideOnLiveFile(record, this.fileTransport.openStreamIdentity());

            if (decision.shouldRotate === false)
            {
                return;
            }

            this.fileTransport.closeWriterForRotationSync();

            if (decision.archivePath !== null && this.observedLiveFile().file !== null)
            {
                this.archiveLiveFileSync(decision.archivePath);
            }

            this.startFreshLiveFile();
        }
        finally
        {
            lockAttempt.lock.release();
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
        this.liveFile = { state: "observed", file: null, openTimestamp: Clock.now(), openTimestampBelongsTo: null };
        this.lastCheckedLiveFileAtMs = performance.now();
        this.bytesAppendedSinceCheck = 0;
    }

    /**
     * A live file removed since the look, by an external `logrotate` say,
     * leaves nothing to archive, so a rename that finds no file is no
     * failure.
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
        // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
        console.error(
            "[Voltis][Logging] Pruning the log archives after a rotation failed, so archives beyond the configured limit " +
            "stay on disk until a later rotation prunes them. The log line that caused the rotation was still written.",
            afterRotationError
        );
    }

    /**
     * Writes to stderr that a rotation was skipped because the stale entry at
     * the rotation lock path could not be removed once moved aside: the
     * logger cannot log its own failure through itself. The error names the
     * path the entry was moved to.
     */
    private static reportStaleLockEntryNotRemoved(setAsideError: RotationLockSetAsideError): void
    {
        // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
        console.error(
            "[Voltis][Logging] Rotating the log file was skipped: the stale entry at the rotation lock path was moved aside " +
            "so the lock could be taken, but could not be removed, so it stays where the error below says until it is removed " +
            "by hand. The log line that would have caused the rotation was still written, to the live file, and the next " +
            "write that needs a rotation makes it.",
            setAsideError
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
