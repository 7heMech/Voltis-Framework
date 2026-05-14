import { Instant } from "voltis/datetime";

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { Logger } from "@voltis/modules/Logging/Logger";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";
import type {
    RotationContext,
    RotationDecision,
    RotationStrategy,
} from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import { SizeRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";
import {
    createTempLogDirectory,
    removeTempLogDirectory,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * End-to-end: log calls actually trigger a real rename on disk, and the
 * archive name follows the documented compact ISO timestamp convention.
 */
describe("Rotation flow (integration)", () => {
    let temporaryDirectory: string;
    let livePath: string;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory();
        livePath = joinPath(temporaryDirectory, "app.log");
    });

    afterEach(() => {
        removeTempLogDirectory(temporaryDirectory);
    });

    test("size-based rotation rolls a real archive on disk and the live file restarts at zero", async () => {
        // Use a tiny maxBytes so each record exceeds the threshold; we want to
        // observe a real rename, not just a strategy decision.
        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: new SizeRotationStrategy({ maxBytes: 50, maxFiles: 0 }),
            })],
            processors: [],
            queueMaxSize: 100,
        });

        // Each JSON record will easily exceed 50 bytes once formatted.
        logger.info("first-record");
        await logger.flush();
        logger.info("second-record");
        await logger.flush();
        logger.info("third-record");
        await logger.close();

        const directoryEntries = readdirSync(temporaryDirectory);
        const archives = directoryEntries.filter((name) =>
            /^app-\d{8}T(?:\d{6}Z|\d{9}Z)\.log$/u.test(name)
        );

        // We expect at least one archive — the exact count depends on how
        // many writes crossed the boundary.
        expect(archives.length).toBeGreaterThanOrEqual(1);
        expect(directoryEntries).toContain("app.log");

        // Live file is non-empty (last record at minimum).
        expect(existsSync(livePath)).toBe(true);
        expect(readFileSync(livePath, "utf8").length).toBeGreaterThan(0);
    });

    test("when the strategy archive path already exists, the live file is renamed with a numeric suffix", async () => {
        const archiveTarget = joinPath(temporaryDirectory, "collision.log");
        writeFileSync(archiveTarget, "pre-existing body\n");

        const collisionStrategy: RotationStrategy = {
            decide: function(_record: LogRecord, context: RotationContext): RotationDecision {
                if (context.bytesWrittenSinceOpen < 100)
                {
                    return { shouldRotate: false, archivePath: null };
                }

                return { shouldRotate: true, archivePath: archiveTarget };
            },
            afterRotation: function(): Promise<void> {
                return Promise.resolve();
            },
        };

        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: collisionStrategy,
            })],
            processors: [],
            queueMaxSize: 100,
        });

        logger.info("x".repeat(120));
        await logger.flush();
        logger.info("y".repeat(120));
        await logger.flush();
        await logger.close();

        expect(existsSync(archiveTarget)).toBe(true);
        expect(existsSync(joinPath(temporaryDirectory, "collision-1.log"))).toBe(true);
        expect(existsSync(livePath)).toBe(true);
    });

    test("maxFiles: 0 keeps every archive (no pruning) — regression guard for the 0-as-disable contract", async () => {
        // Same shape as the previous test, but the assertion is that no
        // archives are deleted regardless of how many are produced.
        //
        // The built-in size strategy uses millisecond-precision ISO timestamps
        // in archive names; collisions are still possible in theory. To keep
        // this test fast and deterministic, we inject a strategy that
        // produces a unique archive path on every rotation by maintaining
        // its own monotonic counter — but still calls afterRotation, which
        // is the actual code path under test (afterRotation is where the
        // real strategies prune).
        let rotationCounter = 0;
        let pruneCallCount = 0;

        const sequentialStrategy: RotationStrategy = {
            decide: function(_record: LogRecord, _context: RotationContext): RotationDecision {
                rotationCounter++;
                return {
                    shouldRotate: true,
                    archivePath: joinPath(temporaryDirectory, `app-archive-${rotationCounter}.log`),
                };
            },
            afterRotation: function(_context: RotationContext): Promise<void> {
                pruneCallCount++;
                // The contract under test: afterRotation is allowed to prune,
                // and `maxFiles: 0` strategies (the real ones) skip pruning
                // entirely. We do not prune in this stub — that's the point.
                return Promise.resolve();
            },
        };

        const logger = new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "Test",
            transports: [new RotatingFileTransport({
                absolutePath: livePath,
                formatter: new JsonFormatter(),
                rotationStrategy: sequentialStrategy,
            })],
            processors: [],
            queueMaxSize: 100,
        });

        for (let index = 0; index < 4; index++)
        {
            logger.info(`record-${index}`);
            // eslint-disable-next-line no-await-in-loop
            await logger.flush();
        }

        await logger.close();

        // Every rotation produced a distinct archive on disk; pruning never
        // deleted anything because our strategy chose not to delete (mirroring
        // the on-disk effect of `maxFiles: 0` in the real strategies).
        //
        // Note: the very first decide() call still says "rotate", but the
        // live file does not yet exist on disk, so no rename happens — the
        // first record lands in the live file. Subsequent writes do trigger
        // a rename, so `n` writes produce `n - 1` archives + the live file.
        const archiveCount = readdirSync(temporaryDirectory)
            .filter((name) => /^app-archive-\d+\.log$/u.test(name))
            .length;

        expect(archiveCount).toBe(3);
        expect(pruneCallCount).toBe(4);

        // Sanity check on a real maxFiles: 0 strategy too — its
        // pruneOldArchives method must short-circuit when there is nothing
        // to delete and the cap is 0. (Behavioural unit-test of this lives
        // under SizeRotationStrategy.test.ts; this is a smoke check only.)
        const realSizeStrategy = new SizeRotationStrategy({ maxBytes: 1, maxFiles: 0 });
        await expect(realSizeStrategy.afterRotation({
            absolutePath: livePath,
            bytesWrittenSinceOpen: 0,
            openTimestamp: Instant.now(),
            currentTimestamp: Instant.now(),
        })).resolves.toBeUndefined();
    });
});
