import { Instant } from "voltis/datetime";

import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { SizeRotationStrategy } from "#voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";
import {
    createTempLogDirectory,
    createWrittenTestLogRecord,
    removeTempLogDirectory,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("SizeRotationStrategy", () => {
    let temporaryDirectory: string;
    let livePath: string;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory();
        livePath = joinPath(temporaryDirectory, "app.log");
    });

    afterEach(() => {
        removeTempLogDirectory(temporaryDirectory);
    });

    describe("decide", () => {
        test("does not rotate while bytesWrittenSinceOpen is below maxBytes", () => {
            const strategy = new SizeRotationStrategy({ maxBytes: 1024 });

            const decision = strategy.decide(createWrittenTestLogRecord(), {
                absolutePath: livePath,
                bytesWrittenSinceOpen: 1023,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            expect(decision.shouldRotate).toBe(false);
        });

        test("rotates as soon as bytesWrittenSinceOpen reaches maxBytes", () => {
            // Boundary check at exactly maxBytes — `<` semantics mean the
            // first record that reaches the cap is what triggers rotation.
            const strategy = new SizeRotationStrategy({ maxBytes: 1024 });

            const decision = strategy.decide(createWrittenTestLogRecord(), {
                absolutePath: livePath,
                bytesWrittenSinceOpen: 1024,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            expect(decision.shouldRotate).toBe(true);
        });

        test("archive name uses a compact ISO timestamp suffix taken from currentTimestamp", () => {
            // Compact ISO removes separators and keeps milliseconds —
            // `2026-05-01T08:42:01.123Z` -> `20260501T084201123Z`.
            const strategy = new SizeRotationStrategy({ maxBytes: 100 });

            const decision = strategy.decide(createWrittenTestLogRecord(), {
                absolutePath: joinPath(temporaryDirectory, "app.log"),
                bytesWrittenSinceOpen: 200,
                openTimestamp: Instant.fromIso("2026-05-01T08:00:00.000Z"),
                currentTimestamp: Instant.fromIso("2026-05-01T08:42:01.123Z"),
            });

            expect(decision.archivePath).toBe(
                joinPath(temporaryDirectory, "app-20260501T084201123Z.log")
            );
        });
    });

    describe("afterRotation pruning", () => {
        function plantArchive(name: string): void
        {
            writeFileSync(joinPath(temporaryDirectory, name), "");
        }

        test("keeps only the newest maxFiles archives — older ones are deleted", async () => {
            // ISO timestamps sort lexicographically in chronological order,
            // so the strategy can prune by sorting the file list.
            plantArchive("app-20260501T080000Z.log");
            plantArchive("app-20260501T090000Z.log");
            plantArchive("app-20260501T100000Z.log");
            plantArchive("app-20260501T110000Z.log");

            const strategy = new SizeRotationStrategy({ maxBytes: 100, maxFiles: 2 });

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            const remaining = readdirSync(temporaryDirectory).sort();
            expect(remaining).toEqual([
                "app-20260501T100000Z.log",
                "app-20260501T110000Z.log",
            ]);
        });

        test("ignores files that do not match the size-archive pattern", () => {
            plantArchive("README.md");
            plantArchive("app.log.bak");
            plantArchive("app-2026-05-01.log"); // daily-style — must be ignored by size strategy
            plantArchive("app-20260501T100000Z.log");
            plantArchive("app-20260501T110000Z.log");

            const strategy = new SizeRotationStrategy({ maxBytes: 100, maxFiles: 1 });

            return strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            }).then(() => {
                const remaining = readdirSync(temporaryDirectory).sort();
                expect(remaining).toContain("README.md");
                expect(remaining).toContain("app.log.bak");
                expect(remaining).toContain("app-2026-05-01.log");
                expect(remaining).toContain("app-20260501T110000Z.log");
                expect(remaining).not.toContain("app-20260501T100000Z.log");
            });
        });

        test("maxFiles: 0 disables pruning entirely", async () => {
            // Same opt-in semantics as the daily strategy.
            plantArchive("app-20260501T080000Z.log");
            plantArchive("app-20260501T090000Z.log");
            plantArchive("app-20260501T100000Z.log");

            const strategy = new SizeRotationStrategy({ maxBytes: 100, maxFiles: 0 });

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            expect(readdirSync(temporaryDirectory)).toHaveLength(3);
        });

        test("uses the documented default of 5 archives when maxFiles is omitted", async () => {
            for (let hour = 0; hour < 10; hour++)
            {
                const hourString = hour.toString().padStart(2, "0");
                plantArchive(`app-20260501T${hourString}0000Z.log`);
            }

            const strategy = new SizeRotationStrategy({ maxBytes: 100 });

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            const remaining = readdirSync(temporaryDirectory)
                .filter((name) => /^app-/u.test(name));

            expect(remaining).toHaveLength(5);
        });

        test("does nothing when the matched archive count is at or below maxFiles", async () => {
            plantArchive("app-20260501T100000Z.log");
            plantArchive("app-20260501T110000Z.log");

            const strategy = new SizeRotationStrategy({ maxBytes: 100, maxFiles: 5 });

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            expect(existsSync(joinPath(temporaryDirectory, "app-20260501T100000Z.log"))).toBe(true);
            expect(existsSync(joinPath(temporaryDirectory, "app-20260501T110000Z.log"))).toBe(true);
        });
    });
});
