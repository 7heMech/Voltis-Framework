import { appendFileSync, closeSync, createWriteStream, fstatSync, mkdirSync, openSync } from "node:fs";
import type { WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { ImmediateWriteOutcome } from "#voltis/modules/Logging/Enums/ImmediateWriteOutcome";
import { AbstractTransport } from "#voltis/modules/Logging/Transports/AbstractTransport";
import type { AbstractTransportOptions } from "#voltis/modules/Logging/Transports/AbstractTransport";
import type { FileIdentity } from "#voltis/modules/Logging/Transports/Types/LiveFileObservation";
import type { WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";

export type FileTransportOptions = AbstractTransportOptions & {
    /**
     * Absolute path to the log file. `LoggerConfigurator` resolves relative
     * paths from `config('logging.transports[].path')` against the application
     * base path before constructing this transport.
     */
    readonly absolutePath: string;
};

/**
 * Appends formatted records to a single file, one line per record.
 *
 * The async path uses a Node.js `WriteStream` opened with `flags: 'a'`
 * (append mode). This keeps the file handle open across writes for efficiency
 * while guaranteeing that every write — including across process restarts —
 * always adds to the end of the file and never overwrites existing content.
 *
 * A record written immediately (a `fatal()` record, or a startup line) uses
 * `appendFileSync` on a descriptor opened with `flags: 'a'`, so it also uses
 * `O_APPEND` at the OS level. Both paths are safe to coexist because
 * `O_APPEND` writes are atomic at the filesystem layer.
 *
 * Parent directories are created lazily on first write — userland does not
 * need to pre-create `storage/logs/`.
 */
export class FileTransport extends AbstractTransport
{
    private readonly absolutePath: string;
    private writeStream: WriteStream | null;
    private hasEnsuredDirectory: boolean;

    public constructor(options: FileTransportOptions)
    {
        super(options);
        this.absolutePath = options.absolutePath;
        this.writeStream = null;
        this.hasEnsuredDirectory = false;
    }

    public override flush(): Promise<void>
    {
        // The WriteStream drains asynchronously on its own; there is no explicit
        // flush API. Returning a resolved promise is correct here — all written
        // data has been handed to the OS by the time the drain event fires, which
        // happens before this method is called in the shutdown sequence.
        return Promise.resolve();
    }

    public override close(): Promise<void>
    {
        if (this.writeStream === null)
        {
            return Promise.resolve();
        }

        return new Promise<void>((resolve) => {
            this.writeStream!.end(() => {
                this.writeStream = null;
                resolve();
            });
        });
    }

    protected override async writeFormattedRecord(_record: WrittenLogRecord, formattedLine: string): Promise<void>
    {
        await this.appendLine(formattedLine);
    }

    protected override writeFormattedRecordImmediately(
        _record: WrittenLogRecord,
        formattedLine: string
    ): ImmediateWriteOutcome
    {
        this.appendLineSync(formattedLine);

        // The line is appended to the file before the write returns.
        return ImmediateWriteOutcome.Written;
    }

    /**
     * Append a pre-formatted line directly. Used by {@link RotatingFileTransport}
     * after it has formatted the record itself; lets the rotating wrapper
     * delegate the actual disk write here without re-running the formatter.
     */
    public async appendLine(formattedLine: string): Promise<void>
    {
        await this.ensureDirectoryExists();

        return new Promise<void>((resolve, reject) => {
            const stream = this.openWriteStream();
            const canContinue = stream.write(`${formattedLine}\n`, "utf8");

            if (canContinue)
            {
                resolve();
                return;
            }

            // Back-pressure: wait for the stream to drain before resolving.
            // Whichever event fires first must remove the other listener — otherwise
            // the orphan listener leaks (MaxListenersExceededWarning under load).
            const onDrain = (): void => {
                stream.off("error", onError);
                resolve();
            };

            const onError = (error: unknown): void => {
                stream.off("drain", onDrain);
                reject(error);
            };

            stream.once("drain", onDrain);
            stream.once("error", onError);
        });
    }

    /**
     * Appends a pre-formatted line at once, through a descriptor opened for
     * appending, and returns which file it went to, read from that
     * descriptor, so {@link RotatingFileTransport} knows the file at the path
     * is one its own lines go to, as the stream tells it on the async path.
     */
    public appendLineSync(formattedLine: string): FileIdentity
    {
        this.ensureDirectoryExistsSync();

        const descriptor = openSync(this.absolutePath, "a");

        try
        {
            const writtenFile = fstatSync(descriptor, { bigint: true });

            appendFileSync(descriptor, `${formattedLine}\n`, { encoding: "utf8" });

            return { device: writtenFile.dev, inode: writtenFile.ino };
        }
        finally
        {
            closeSync(descriptor);
        }
    }

    /**
     * Close the write stream so {@link RotatingFileTransport} can safely rename
     * the underlying file. The next write reopens a fresh stream against the
     * (now empty) live path.
     */
    public async closeWriterForRotation(): Promise<void>
    {
        return this.close();
    }

    /**
     * Releases the write stream from {@link RotatingFileTransport}'s sync
     * rotation path, at once, without discarding what it has buffered.
     *
     * The reference is dropped now, so every later write opens a fresh
     * stream against the live path, while `.end()` goes on flushing the
     * lines already written to the stream. Where they land depends on
     * whether the stream has opened its file yet: once it has, they go to
     * that file, the one about to become the archive, which follows them
     * through the rename; before it has (it opens the path when the event
     * loop next turns), they go to the new live file at the path. Either
     * way no line is lost. `.destroy()` would discard those lines, and fail
     * the writes still pending on the stream, which then crashes the
     * process.
     */
    public closeWriterForRotationSync(): void
    {
        const closingStream = this.writeStream;

        if (closingStream === null)
        {
            return;
        }

        this.writeStream = null;
        closingStream.once("error", (streamError: unknown) => {
            // The logger cannot log its own transport's failure.
            // eslint-disable-next-line no-console -- the logger cannot log its own failure through itself
            console.error(
                "[Voltis][Logging] A log file's stream failed while flushing its last lines before a rotation.",
                streamError
            );
        });
        closingStream.end();
    }

    public get path(): string
    {
        return this.absolutePath;
    }

    /**
     * Which file the open write stream writes to, read from its descriptor,
     * so {@link RotatingFileTransport} can tell when another process has
     * renamed it away. `null` when no stream is open, or the stream has not
     * yet reported the descriptor it opened, which it does when the event
     * loop next turns: its open may already have happened, on the file at
     * the path when the stream was created, so `null` never says which file
     * that is.
     */
    public openStreamIdentity(): FileIdentity | null
    {
        // The descriptor is on every opened stream, though the stream's type
        // does not declare it.
        const descriptor: unknown = (this.writeStream as { readonly fd?: unknown } | null)?.fd;

        if (typeof descriptor !== "number")
        {
            return null;
        }

        const descriptorStats = fstatSync(descriptor, { bigint: true });

        return { device: descriptorStats.dev, inode: descriptorStats.ino };
    }

    private openWriteStream(): WriteStream
    {
        if (this.writeStream !== null)
        {
            return this.writeStream;
        }

        // flags: 'a' — O_APPEND | O_CREAT | O_WRONLY.
        // Always appends to the end of the file, never overwrites. New files
        // are created automatically if the path does not exist yet.
        this.writeStream = createWriteStream(this.absolutePath, { flags: "a", encoding: "utf8" });
        return this.writeStream;
    }

    private async ensureDirectoryExists(): Promise<void>
    {
        if (this.hasEnsuredDirectory)
        {
            return;
        }

        await mkdir(dirname(this.absolutePath), { recursive: true });
        this.hasEnsuredDirectory = true;
    }

    private ensureDirectoryExistsSync(): void
    {
        if (this.hasEnsuredDirectory)
        {
            return;
        }

        mkdirSync(dirname(this.absolutePath), { recursive: true });
        this.hasEnsuredDirectory = true;
    }
}
