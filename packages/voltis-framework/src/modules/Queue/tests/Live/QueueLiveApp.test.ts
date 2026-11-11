import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The queue's live fixture end to end, as every later live queue suite uses
 * it: composed over the harness's database, booted in-process to install the
 * tables and queue a job, and served by a real `queue:work` process, whose
 * lease thread renews against the same database. If any link fails here,
 * the worker, supervisor and scheduler suites cannot run at all.
 *
 * Runs only under the open gate (`bun run test:queue:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_live_app" });

let noteDirectory: string;

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    noteDirectory = await mkdtemp(joinPath(tmpdir(), "voltis-queue-live-app-notes-"));
});

afterAll(async () =>
{
    await harness.stop();

    if (noteDirectory !== undefined)
    {
        await rm(noteDirectory, { recursive: true, force: true });
    }
});

describe("QueueLiveApp", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();

    liveTest("a job queued in-process on the database connection is run once by a spawned worker, and kept as finished", async () =>
    {
        const composedRoot = await QueueLiveApp.compose(harness, "voltis-live-queue-live-app");
        const application = await LiveApp.boot(composedRoot);
        const queues = await application.container.resolve(QueueManager);
        const noteFile = joinPath(noteDirectory, "round-trip.jsonl");
        const NoteJob = await QueueLiveApp.jobClass(composedRoot, "NoteJob");

        await (await queues.tableInstallerFor("database")).install();
        await queues.push(NoteJob, { noteFile: noteFile, label: "round-trip" }, { connection: "database" });

        const worker = await QueueLiveApp.startWorker(composedRoot, ["--max-jobs=1"]);

        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

        const notes = QueueLiveApp.notesIn(noteFile);

        expect(notes).toHaveLength(1);
        expect(notes[0]).toMatchObject({ job: "NoteJob", label: "round-trip", attempt: 1, queue: "default" });
        // Run by the worker, not by this process under the sync driver.
        expect(notes[0]?.pid).toBe(worker.pid);

        const finished = await harness.adminExecute(
            `select count(*)::int as finished from ${harness.schemaName}.finished_jobs`
        );
        const waiting = await harness.adminExecute(`select count(*)::int as waiting from ${harness.schemaName}.jobs`);

        expect(finished.rows[0]).toEqual({ finished: 1 });
        expect(waiting.rows[0]).toEqual({ waiting: 0 });
    }, 60_000);

    liveTest("a job class the test asks for that the fixture lacks is refused, naming it", async () =>
    {
        const composedRoot = await QueueLiveApp.compose(harness, "voltis-live-queue-live-app");

        await expect(QueueLiveApp.jobClass(composedRoot, "NoSuchJob")).rejects.toThrow("has no probe job 'NoSuchJob'");
    });
});
