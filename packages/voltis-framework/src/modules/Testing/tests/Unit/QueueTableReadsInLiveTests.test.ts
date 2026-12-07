import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * No live test names the queue's tables in the harness's schema itself.
 * Every worker serves the framework's own queue, and a worker running as
 * an hour begins queues the framework's hourly prunes there, so a live
 * case that read every row of `jobs`, `failed_jobs` or `finished_jobs`
 * could find a job it never queued, and fail only when its run crossed
 * the hour. A case reads the application's rows through
 * `QueueLiveApp.applicationRowsOf()`, `applicationRowCount()` or
 * `applicationRowsFrom()`, and names the whole table through
 * `QueueLiveApp.wholeTableOf()` only to change rows, lock them or add a
 * trigger, or to read the framework's own jobs on purpose, so each
 * choice is written where a reviewer sees it.
 *
 * The scan reads every `tests/Live/` file under `src/modules/` and finds
 * the two ways of naming a table literally: `harness.qualifiedName("jobs")`,
 * and `${harness.schemaName}.jobs` after an SQL keyword. A helper that
 * builds a name from a variable is not found by the scan, so one that
 * reads the queue's tables goes through `QueueLiveApp` instead.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const QUEUE_TABLES = "jobs|failed_jobs|finished_jobs";

/** `harness.qualifiedName("jobs")`, with any spacing inside the call. */
const QUALIFIED_NAME_PATTERN = new RegExp(`harness\\.qualifiedName\\(\\s*"(${QUEUE_TABLES})"\\s*\\)`, "u");

/**
 * `${harness.schemaName}.jobs` written where SQL names a table, after a
 * keyword. The same text in a message a case expects (`cannot use
 * '${harness.schemaName}.jobs'`) follows a quote, and is not a statement.
 */
const SCHEMA_NAME_PATTERN = new RegExp(
    `\\b(from|join|into|update|table|truncate|on)\\s+\\$\\{harness\\.schemaName\\}\\.(${QUEUE_TABLES})\\b`,
    "iu"
);

function liveTestFiles(directory: string): readonly string[]
{
    return readdirSync(directory).flatMap((entry) =>
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            return entry === "fixtures" ? [] : liveTestFiles(fullPath);
        }

        return fullPath.split(sep).includes("Live") && entry.endsWith(".test.ts") ? [fullPath] : [];
    });
}

/** Each line that names a queue table literally, as `file:line text`. */
function literalQueueTableNamesIn(filePath: string): readonly string[]
{
    const relativePath = relative(MODULES_ROOT, filePath).split(sep).join("/");

    return readFileSync(filePath, "utf-8")
        .split("\n")
        .flatMap((line, index) => namesAQueueTable(line) ? [`${relativePath}:${index + 1} ${line.trim()}`] : []);
}

function namesAQueueTable(line: string): boolean
{
    return QUALIFIED_NAME_PATTERN.test(line) || SCHEMA_NAME_PATTERN.test(line);
}

describe("live tests read the queue's tables through QueueLiveApp", () =>
{
    test("the scan reaches the live tiers of every module that runs queue workers", () =>
    {
        const scanned = liveTestFiles(MODULES_ROOT).map((filePath) => relative(MODULES_ROOT, filePath).split(sep).join("/"));

        expect(scanned).toEqual(expect.arrayContaining([
            "Queue/tests/Live/WorkerLeaseThread.test.ts",
            "Queue/tests/Live/ControlCommands.test.ts",
            "Queue/tests/Live/QueueWorkCommand.test.ts",
            "Mail/tests/Live/QueuedMailWorkersLive.test.ts",
            "Auth/tests/Live/AuthMailWorkersLive.test.ts",
        ]));
    });

    test("the patterns find both literal forms in SQL, and leave alone the helper's calls and a message naming a table", () =>
    {
        expect(namesAQueueTable('`select id from ${harness.qualifiedName("jobs")}`')).toBe(true);
        expect(namesAQueueTable('`select count(*) from ${harness.qualifiedName( "failed_jobs" )}`')).toBe(true);
        expect(namesAQueueTable("`update ${harness.schemaName}.finished_jobs set id = 1`")).toBe(true);
        expect(namesAQueueTable("`select * from ${harness.schemaName}.jobs`")).toBe(true);

        expect(namesAQueueTable('`select id from ${QueueLiveApp.applicationRowsFrom(harness, "jobs")}`')).toBe(false);
        expect(namesAQueueTable('`update ${QueueLiveApp.wholeTableOf(harness, "jobs")} set id = 1`')).toBe(false);
        expect(namesAQueueTable("`cannot use '${harness.schemaName}.failed_jobs', which its`")).toBe(false);
        expect(namesAQueueTable('`select id from ${harness.qualifiedName("job_schedules")}`')).toBe(false);
    });

    test("no live test names the queue's jobs, failed jobs or finished jobs table itself", () =>
    {
        const literalNames = liveTestFiles(MODULES_ROOT).flatMap(literalQueueTableNamesIn);

        expect(literalNames).toEqual([]);
    });
});
