import { Instant } from "voltis/datetime";

import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { DailyRotationStrategy } from "#voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
import {
    createTempLogDirectory,
    createWrittenTestLogRecord,
    removeTempLogDirectory,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

describe("DailyRotationStrategy", () => {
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
        test("does not rotate while the open day matches the current day", () => {
            const strategy = new DailyRotationStrategy();

            const decision = strategy.decide(createWrittenTestLogRecord(), {
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.fromIso("2026-05-01T08:00:00.000Z"),
                currentTimestamp: Instant.fromIso("2026-05-01T23:59:59.999Z"),
            });

            expect(decision.shouldRotate).toBe(false);
            expect(decision.archivePath).toBeNull();
        });

        test("triggers rotation as soon as the UTC day boundary is crossed", () => {
            // Lazy rotation — the first record after midnight UTC is what
            // actually rolls the file. A process idle across midnight does
            // not produce extra files; this is by design.
            const strategy = new DailyRotationStrategy();

            const decision = strategy.decide(createWrittenTestLogRecord(), {
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.fromIso("2026-05-01T23:59:59.999Z"),
                currentTimestamp: Instant.fromIso("2026-05-02T00:00:00.000Z"),
            });

            expect(decision.shouldRotate).toBe(true);
        });

        test("archive name uses the OPEN day (the day whose records the file contains)", () => {
            // Important detail: the archive is named for the day whose records
            // it contains, not the day rotation actually happens.
            const strategy = new DailyRotationStrategy();

            const decision = strategy.decide(createWrittenTestLogRecord(), {
                absolutePath: joinPath(temporaryDirectory, "app.log"),
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.fromIso("2026-05-01T08:00:00.000Z"),
                currentTimestamp: Instant.fromIso("2026-05-02T00:00:01.000Z"),
            });

            expect(decision.shouldRotate).toBe(true);
            expect(decision.archivePath).toBe(joinPath(temporaryDirectory, "app-2026-05-01.log"));
        });

        test("preserves the file extension when building the archive name", () => {
            const strategy = new DailyRotationStrategy();

            const decision = strategy.decide(createWrittenTestLogRecord(), {
                absolutePath: joinPath(temporaryDirectory, "billing.audit.log"),
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.fromIso("2026-05-01T08:00:00.000Z"),
                currentTimestamp: Instant.fromIso("2026-05-02T00:00:00.000Z"),
            });

            expect(decision.archivePath).toBe(
                joinPath(temporaryDirectory, "billing.audit-2026-05-01.log")
            );
        });
    });

    describe("afterRotation pruning", () => {
        function plantArchive(name: string): void
        {
            writeFileSync(joinPath(temporaryDirectory, name), "");
        }

        test("keeps only the newest maxFiles archives by date — older ones are deleted", async () => {
            // Order is determined by the YYYY-MM-DD suffix, which sorts
            // chronologically by lexicographic order.
            plantArchive("app-2026-04-25.log");
            plantArchive("app-2026-04-26.log");
            plantArchive("app-2026-04-27.log");
            plantArchive("app-2026-04-28.log");

            const strategy = new DailyRotationStrategy({ maxFiles: 2 });

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            const remaining = readdirSync(temporaryDirectory).sort();
            expect(remaining).toEqual(["app-2026-04-27.log", "app-2026-04-28.log"]);
        });

        test("does not touch files that do not match the daily archive pattern", () => {
            // Random sibling files (manual notes, lock files) must survive.
            plantArchive("README.md");
            plantArchive("app.log.bak");
            plantArchive("app-2026-04-26.log");
            plantArchive("app-2026-04-27.log");
            plantArchive("app-2026-04-28.log");

            const strategy = new DailyRotationStrategy({ maxFiles: 1 });

            return strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            }).then(() => {
                const remaining = readdirSync(temporaryDirectory).sort();
                expect(remaining).toContain("README.md");
                expect(remaining).toContain("app.log.bak");
                expect(remaining).toContain("app-2026-04-28.log");
                expect(remaining).not.toContain("app-2026-04-26.log");
                expect(remaining).not.toContain("app-2026-04-27.log");
            });
        });

        test("does nothing when the matched archive count is at or below maxFiles", async () => {
            plantArchive("app-2026-04-27.log");
            plantArchive("app-2026-04-28.log");

            const strategy = new DailyRotationStrategy({ maxFiles: 5 });

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            expect(existsSync(joinPath(temporaryDirectory, "app-2026-04-27.log"))).toBe(true);
            expect(existsSync(joinPath(temporaryDirectory, "app-2026-04-28.log"))).toBe(true);
        });

        test("maxFiles: 0 disables pruning entirely — every archive is kept", async () => {
            // Documented contract: 0 means "keep all archives". This used to
            // mean the opposite by accident; the regression test enforces the
            // current — correct — behaviour.
            plantArchive("app-2026-04-25.log");
            plantArchive("app-2026-04-26.log");
            plantArchive("app-2026-04-27.log");

            const strategy = new DailyRotationStrategy({ maxFiles: 0 });

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            const remaining = readdirSync(temporaryDirectory).sort();
            expect(remaining).toEqual([
                "app-2026-04-25.log",
                "app-2026-04-26.log",
                "app-2026-04-27.log",
            ]);
        });

        test("uses the documented default of 14 archives when maxFiles is omitted", async () => {
            // Verifying the documented default behaviour.
            for (let day = 1; day <= 20; day++)
            {
                const dayString = day.toString().padStart(2, "0");
                plantArchive(`app-2026-04-${dayString}.log`);
            }

            const strategy = new DailyRotationStrategy();

            await strategy.afterRotation({
                absolutePath: livePath,
                bytesWrittenSinceOpen: 0,
                openTimestamp: Instant.now(),
                currentTimestamp: Instant.now(),
            });

            const remaining = readdirSync(temporaryDirectory)
                .filter((name) => /^app-/u.test(name));

            expect(remaining).toHaveLength(14);
        });
    });
});
