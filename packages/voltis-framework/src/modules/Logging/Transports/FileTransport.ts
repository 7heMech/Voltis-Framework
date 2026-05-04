import { appendFileSync, createWriteStream, mkdirSync } from "node:fs";
import type { WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { AbstractTransport } from "@voltis/modules/Logging/Transports/AbstractTransport";
import type { AbstractTransportOptions } from "@voltis/modules/Logging/Transports/AbstractTransport";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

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
 * The sync path (used for `fatal()` and startup logs) uses `appendFileSync`
 * which also uses `O_APPEND` at the OS level. Both paths are safe to coexist
 * because `O_APPEND` writes are atomic at the filesystem layer.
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

    protected override async writeFormattedRecord(_record: LogRecord, formattedLine: string): Promise<void>
    {
        await this.appendLine(formattedLine);
    }

    protected override writeFormattedRecordSync(_record: LogRecord, formattedLine: string): void
    {
        this.appendLineSync(formattedLine);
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

    public appendLineSync(formattedLine: string): void
    {
        this.ensureDirectoryExistsSync();
        appendFileSync(this.absolutePath, `${formattedLine}\n`, { encoding: "utf8" });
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
     * Synchronously destroy the write stream so {@link RotatingFileTransport}
     * can safely rename the underlying file from the sync rotation path.
     *
     * `.destroy()` is used rather than `.end()` because `.end()` is
     * asynchronous — it drains the internal buffer and calls back on the next
     * tick. In the sync/fatal path we need the handle released immediately so
     * the rename completes before any subsequent async drain writes try to open
     * a new stream against the same path.
     *
     * Any writes already in-flight on the stream before this call are headed
     * for the old (pre-rename) file, which is correct — they belong to the
     * archive. Writes that arrive after will open a fresh stream against the
     * new live path.
     */
    public closeWriterForRotationSync(): void
    {
        if (this.writeStream === null)
        {
            return;
        }

        this.writeStream.destroy();
        this.writeStream = null;
    }

    public get path(): string
    {
        return this.absolutePath;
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
