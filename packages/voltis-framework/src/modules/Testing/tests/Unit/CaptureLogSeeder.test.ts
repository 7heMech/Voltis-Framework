import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { ServerCaptureLog } from "#voltis/modules/Console/ServerControl/ServerCaptureLog";
import { QueueCaptureLog } from "#voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { CaptureLogSeeder } from "#voltis/modules/Testing/Internal/Console/CaptureLogSeeder";

/**
 * Seeding the text an earlier run left in a capture log, which a launcher
 * suite does before a launch to show that what the launch reports is
 * read from its own attempt only. The seed must land exactly where the
 * launcher reads, in a directory that does not exist yet in a fresh app
 * root, byte for byte, since a launch's report is cut from the log by
 * its size in bytes.
 */

let applicationRoot: string;

beforeEach(() =>
{
    applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-capture-log-seeder-"));
});

afterEach(() =>
{
    rmSync(applicationRoot, { recursive: true, force: true });
});

describe("CaptureLogSeeder", () =>
{
    test.each([
        ["the queue's capture log", (root: string) => new QueueCaptureLog(root)],
        ["the server's capture log", (root: string) => new ServerCaptureLog(root)],
    ])("seeds %s at its own path, making the directories a fresh app root lacks", (_, captureLogAt) =>
    {
        const captureLog = captureLogAt(applicationRoot);

        expect(existsSync(captureLog.path)).toBe(false);

        CaptureLogSeeder.seed(captureLog, "an earlier run's output\n");

        expect(readFileSync(captureLog.path, "utf-8")).toBe("an earlier run's output\n");
    });

    test("writes the text as UTF-8, so the log's size in bytes is the text's, astral characters included", () =>
    {
        const captureLog = new QueueCaptureLog(applicationRoot);
        const seededText = "old run noise \u{1F642}\n";

        CaptureLogSeeder.seed(captureLog, seededText);

        expect(captureLog.sizeNow()).toBe(Buffer.byteLength(seededText, "utf8"));
        expect(captureLog.sizeNow()).toBeGreaterThan(seededText.length);
    });

    test("replaces what the log held, so a case's seed is the whole earlier run, never appended to one before it", () =>
    {
        const captureLog = new QueueCaptureLog(applicationRoot);

        CaptureLogSeeder.seed(captureLog, "the first seed, which is longer\n");
        CaptureLogSeeder.seed(captureLog, "second\n");

        expect(readFileSync(captureLog.path, "utf-8")).toBe("second\n");
    });

    test("an empty seed leaves an empty log, which a launcher reads as having no earlier output", () =>
    {
        const captureLog = new QueueCaptureLog(applicationRoot);

        CaptureLogSeeder.seed(captureLog, "");

        expect(existsSync(captureLog.path)).toBe(true);
        expect(captureLog.sizeNow()).toBe(0);
    });
});
