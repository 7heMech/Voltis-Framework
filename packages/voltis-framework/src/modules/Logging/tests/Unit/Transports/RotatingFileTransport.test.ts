import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import { RotatingFileTransport } from "#voltis/modules/Logging/Transports/RotatingFileTransport";
import type {
    RotationContext,
    RotationDecision,
    RotationStrategy,
} from "#voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import { SizeRotationStrategy } from "#voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";
import {
    createTempLogDirectory,
    createWrittenTestLogRecord,
    removeTempLogDirectory,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Test strategy that rotates on demand via {@link triggerNextRotation}. Avoids
 * having to manipulate timestamps or file sizes — the transport is exercised
 * end-to-end against the real filesystem.
 *
 * Once armed, it decides to rotate on every `decide()` until the rotation has
 * run its `afterRotation()`: the transport asks again under the rotation lock
 * before it rotates, so a decision must hold for as long as the rotation it
 * asks for has not happened.
 */
class ProgrammableStrategy implements RotationStrategy
{
    public afterRotationCalls: number = 0;
    private nextDecision: RotationDecision = { shouldRotate: false, archivePath: null };
    private nextAfterRotationError: Error | null = null;

    public armNextAfterRotationRejection(error: Error): void
    {
        this.nextAfterRotationError = error;
    }

    public triggerNextRotation(archivePath: string): void
    {
        this.nextDecision = { shouldRotate: true, archivePath: archivePath };
    }

    public decide(_record: LogRecord, _context: RotationContext): RotationDecision
    {
        return this.nextDecision;
    }

    public afterRotation(_context: RotationContext): Promise<void>
    {
        this.nextDecision = { shouldRotate: false, archivePath: null };
        this.afterRotationCalls++;

        if (this.nextAfterRotationError !== null)
        {
            const error = this.nextAfterRotationError;
            this.nextAfterRotationError = null;
            return Promise.reject(error);
        }

        return Promise.resolve();
    }
}

describe("RotatingFileTransport (real disk writes)", () => {
    let temporaryDirectory: string;
    let livePath: string;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory();
        livePath = joinPath(temporaryDirectory, "app.log");
    });

    afterEach(() => {
        removeTempLogDirectory(temporaryDirectory);
    });

    describe("async rotation path", () => {
        test("renames the live file to the archive path on the rotating write and reopens fresh", async () => {
            const strategy = new ProgrammableStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            await transport.handle(createWrittenTestLogRecord({ message: "before-rotate" }));

            // Schedule a rotation for the next write.
            const archivePath = joinPath(temporaryDirectory, "app-archive.log");
            strategy.triggerNextRotation(archivePath);

            await transport.handle(createWrittenTestLogRecord({ message: "after-rotate" }));
            await transport.close();

            // Archive must contain only the pre-rotation record; the live
            // file must contain only the post-rotation record.
            expect(existsSync(archivePath)).toBe(true);
            expect(readFileSync(archivePath, "utf8")).toContain("before-rotate");

            expect(existsSync(livePath)).toBe(true);
            expect(readFileSync(livePath, "utf8")).toContain("after-rotate");
            expect(readFileSync(livePath, "utf8")).not.toContain("before-rotate");
        });

        test("invokes afterRotation on the strategy after a successful rotation so pruning runs", async () => {
            const strategy = new ProgrammableStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            await transport.handle(createWrittenTestLogRecord({ message: "first" }));

            strategy.triggerNextRotation(joinPath(temporaryDirectory, "app-archive.log"));
            await transport.handle(createWrittenTestLogRecord({ message: "second" }));

            await transport.close();

            expect(strategy.afterRotationCalls).toBe(1);
        });

        test("regression: a failed prune after an async rotation still writes the line whose write rotated the file, and reports the failure to stderr", async () => {
            // The prune was awaited before the line was appended, so a prune
            // that kept failing (an entry it cannot remove) lost the record
            // that triggered every rotation.
            const strategy = new ProgrammableStrategy();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            try
            {
                await transport.handle(createWrittenTestLogRecord({ message: "before-rotate" }));
                strategy.triggerNextRotation(joinPath(temporaryDirectory, "app-archive.log"));
                strategy.armNextAfterRotationRejection(new Error("simulated-prune-failure"));

                await transport.handle(createWrittenTestLogRecord({ message: "rotating-line" }));
                await transport.close();

                expect(strategy.afterRotationCalls).toBe(1);
                expect(readFileSync(livePath, "utf8")).toContain("rotating-line");
                expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
                expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toContain("The log line that caused the rotation was still written.");
                expect((consoleErrorSpy.mock.calls[0]?.[1] as Error).message).toBe("simulated-prune-failure");
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });

        test("collision disambiguation uses basename-counter when archive path has no extension", async () => {
            const nestedDirectory = joinPath(temporaryDirectory, "logs");
            mkdirSync(nestedDirectory, { recursive: true });
            const liveNoExtension = joinPath(nestedDirectory, "app");
            const archiveTarget = joinPath(nestedDirectory, "collision");
            writeFileSync(archiveTarget, "occupied\n");

            const strategy = new ProgrammableStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: liveNoExtension,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            await transport.handle(createWrittenTestLogRecord({ message: "first" }));
            strategy.triggerNextRotation(archiveTarget);
            await transport.handle(createWrittenTestLogRecord({ message: "second" }));
            await transport.close();

            expect(existsSync(archiveTarget)).toBe(true);
            expect(existsSync(joinPath(nestedDirectory, "collision-1"))).toBe(true);
            expect(existsSync(liveNoExtension)).toBe(true);
        });

        test("a size rotation happens at the line that crosses maxBytes though the lines before it are still buffered in the stream, which is flushed before the file is judged under the lock", async () => {
            // Written without the event loop turning, the lines sit in the
            // stream, not on disk, when the fifth line's write decides to
            // rotate; judged by its real size before they are flushed, the
            // file would not be due yet, and would grow past maxBytes.
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: new SizeRotationStrategy({ maxBytes: 4096, maxFiles: 0 }),
            });

            for (let lineNumber = 0; lineNumber < 6; lineNumber++)
            {
                await transport.handle(createWrittenTestLogRecord({ message: `line ${lineNumber} ${"x".repeat(1000)}` }));
            }

            await transport.close();

            const archiveNames = readdirSync(temporaryDirectory).filter((fileName) => fileName !== "app.log");
            const shortMessagesIn = (path: string): readonly string[] =>
                readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0).map((line) => String(JSON.parse(line).message).slice(0, 6));

            expect(archiveNames).toHaveLength(1);
            expect(shortMessagesIn(joinPath(temporaryDirectory, archiveNames[0] ?? ""))).toEqual(["line 0", "line 1", "line 2", "line 3"]);
            expect(shortMessagesIn(livePath)).toEqual(["line 4", "line 5"]);
        });

        test("does not rename when the strategy returns shouldRotate: false", async () => {
            const strategy = new ProgrammableStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            for (let index = 0; index < 3; index++)
            {
                await transport.handle(createWrittenTestLogRecord({ message: `m-${index}` }));
            }

            await transport.close();

            expect(strategy.afterRotationCalls).toBe(0);
            expect(readdirSync(temporaryDirectory)).toEqual(["app.log"]);
        });
    });

    describe("sync rotation path", () => {
        test("closes the underlying writer before renaming so no async drain ever lands in the archive", () => {
            // Regression test for the bug where sync rotation renamed the
            // file but left the FileTransport's WriteStream pointing at the
            // archived inode. Subsequent async writes then ended up in the
            // archive instead of the new live file.
            const strategy = new ProgrammableStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            // Force the async path to open the WriteStream first.
            transport.writeImmediately(createWrittenTestLogRecord({ message: "before-rotate" }));

            const archivePath = joinPath(temporaryDirectory, "app-sync-archive.log");
            strategy.triggerNextRotation(archivePath);

            transport.writeImmediately(createWrittenTestLogRecord({ message: "after-rotate" }));

            // Archive contains only pre-rotation; live file contains only
            // post-rotation. If the writer was not closed, async drain bytes
            // would have leaked into the archive.
            expect(readFileSync(archivePath, "utf8")).toContain("before-rotate");
            expect(readFileSync(livePath, "utf8")).toContain("after-rotate");
            expect(readFileSync(livePath, "utf8")).not.toContain("before-rotate");
        });

        test("does not crash when the strategy decides to rotate but the live file does not exist yet", () => {
            // A newly-constructed transport with no writes yet must not fail
            // when someone manually triggers rotation (rare, but possible).
            const strategy = new ProgrammableStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            strategy.triggerNextRotation(joinPath(temporaryDirectory, "app-archive.log"));

            expect(() => transport.writeImmediately(createWrittenTestLogRecord({ message: "first" }))).not.toThrow();
            // The first record lands in the live file (archive was skipped
            // because the file did not exist yet at rename time).
            expect(readFileSync(livePath, "utf8")).toContain("first");
        });

        test("sync rotation attaches rejection handling so a failing afterRotation does not become unhandled, and reports it to stderr", async () => {
            const strategy = new ProgrammableStrategy();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
            strategy.armNextAfterRotationRejection(new Error("simulated-prune-failure"));

            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            transport.writeImmediately(createWrittenTestLogRecord({ message: "before" }));
            strategy.triggerNextRotation(joinPath(temporaryDirectory, "sync-arch.log"));

            expect(() => transport.writeImmediately(createWrittenTestLogRecord({ message: "after" }))).not.toThrow();

            await new Promise<void>((resolve) => {
                setImmediate(() => {
                    resolve();
                });
            });

            expect(strategy.afterRotationCalls).toBe(1);
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
            expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toContain("Pruning the log archives after a rotation failed");
            consoleErrorSpy.mockRestore();

            await transport.close();
        });
    });

    describe("path getter", () => {
        test("returns the absolute live-file path the transport was constructed with, before any write occurs", () => {
            // `Logger.describeFileTransportPaths` reads this getter to build
            // the "your logs are here" list, so it must be correct from
            // construction — not only after the first write opens the file.
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: new ProgrammableStrategy(),
            });

            expect(transport.path).toBe(livePath);
        });

        test("keeps reporting the live path after a rotation - the archive rename never changes path", async () => {
            const strategy = new ProgrammableStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            await transport.handle(createWrittenTestLogRecord({ message: "before-rotate" }));

            const archivePath = joinPath(temporaryDirectory, "app-archive.log");
            strategy.triggerNextRotation(archivePath);
            await transport.handle(createWrittenTestLogRecord({ message: "after-rotate" }));
            await transport.close();

            // First pin that the rotation genuinely happened — `path` is a
            // readonly field set at construction, so without this the
            // assertions below are true even if rotation is deleted
            // outright and the test proves nothing about it.
            expect(existsSync(archivePath)).toBe(true);
            expect(strategy.afterRotationCalls).toBe(1);

            // The rotation renamed the on-disk file to archivePath, but the
            // transport keeps writing (and reporting) the stable live path.
            expect(transport.path).toBe(livePath);
            expect(transport.path).not.toBe(archivePath);
        });

        test("preserves a non-ASCII path verbatim - no Unicode normalisation of emoji or combining marks", () => {
            // "e\u0301" (e + combining acute) differs from its NFC form
            // "\u00E9" even though both render identically. The getter must
            // hand back the exact string it was constructed with; escape
            // sequences keep the decomposed form pinned in source. The
            // transport is never written to, so the path never touches the
            // (potentially normalising) filesystem.
            const decomposedPath = joinPath(temporaryDirectory, "re\u0301sume\u0301 \u{1F642}.log");
            const nfcVariant = decomposedPath.normalize("NFC");

            // Fixture sanity: the two forms must genuinely differ, otherwise
            // the verbatim assertions below would be vacuous.
            expect(decomposedPath).not.toBe(nfcVariant);

            const transport = new RotatingFileTransport({
                absolutePath: decomposedPath,
                formatter: new JsonFormatter(),
                rotationStrategy: new ProgrammableStrategy(),
            });

            expect(transport.path).toBe(decomposedPath);
            expect(transport.path).not.toBe(nfcVariant);
        });
    });

    describe("byte counter recovery", () => {
        test("seeds bytesWrittenSinceOpen from the existing file size before the first decide()", async () => {
            // Important so that size-based rotation does not over-grow when a
            // previous process left a partially-filled file behind. The
            // strategy must see the true file size from the very first
            // decide() call.
            const preExistingContent = "x".repeat(2048) + "\n";
            writeFileSync(livePath, preExistingContent, "utf8");

            const recordedContexts: RotationContext[] = [];

            class CapturingStrategy implements RotationStrategy
            {
                public decide(_record: LogRecord, context: RotationContext): RotationDecision
                {
                    recordedContexts.push(context);
                    return { shouldRotate: false, archivePath: null };
                }
                public afterRotation(): Promise<void> { return Promise.resolve(); }
            }

            const strategy = new CapturingStrategy();
            const transport = new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: strategy,
            });

            // `close()` must be awaited before returning so the underlying
            // WriteStream fully flushes and releases its file handle before
            // `afterEach` deletes the temp directory. Without this, Node.js
            // schedules the async `open` syscall after the directory is gone,
            // producing an unhandled ENOENT between tests.
            try
            {
                await transport.handle(createWrittenTestLogRecord({ message: "first" }));
                expect(recordedContexts[0]?.bytesWrittenSinceOpen).toBe(preExistingContent.length);
            }
            finally
            {
                await transport.close();
            }
        });
    });
});
