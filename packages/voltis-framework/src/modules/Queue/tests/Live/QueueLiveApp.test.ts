import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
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
 * lease thread renews against the same database, and the jobs a case
 * queued read back without the framework's own. If any link fails here,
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

    liveTest("applicationRowsOf() reads the jobs on the application's queues, the default one and a named one, with the columns and in the order asked for, and leaves out a job on the framework's own queue", async () =>
    {
        await harness.resetOwnSchemas();

        const composedRoot = await QueueLiveApp.compose(harness, "voltis-live-queue-live-app-rows");
        const application = await LiveApp.boot(composedRoot);
        const queues = await application.container.resolve(QueueManager);
        const NoteJob = await QueueLiveApp.jobClass(composedRoot, "NoteJob");
        const noteFile = joinPath(noteDirectory, "application-rows.jsonl");

        await (await queues.tableInstallerFor("database")).install();
        await queues.push(NoteJob, { noteFile: noteFile, label: "alpha" }, { connection: "database" });
        await queues.push(NoteJob, { noteFile: noteFile, label: "beta" }, { connection: "database", queue: "reports" });
        await queues.push(NoteJob, { noteFile: noteFile, label: "framework" }, { connection: "database" });
        // An application cannot queue a job on the framework's own queue, so
        // one of its rows is moved there by hand.
        await harness.adminExecute(
            `update ${harness.qualifiedName("jobs")} set queue = $1 where payload ->> 'label' = 'framework'`,
            [QueueValueDomain.INTERNAL_QUEUE_NAME]
        );

        const everyRow = await harness.adminExecute(`select count(*)::int as row_count from ${harness.qualifiedName("jobs")}`);

        expect(everyRow.rows).toEqual([{ row_count: 3 }]);
        expect(await QueueLiveApp.applicationRowsOf(harness, "jobs", {
            columns: ["payload ->> 'label' as label", "queue"],
            orderBy: "label desc",
        })).toEqual([
            { label: "beta", queue: "reports" },
            { label: "alpha", queue: "default" },
        ]);
        expect(await QueueLiveApp.applicationRowsOf(harness, "failed_jobs", { columns: ["id"], orderBy: "id" })).toEqual([]);
    }, 30_000);

    liveTest("runWorkerUntilItExits() hands back the worker once it has taken the jobs it was told to take and exited with code 0", async () =>
    {
        await harness.resetOwnSchemas();

        const composedRoot = await QueueLiveApp.compose(harness, "voltis-live-queue-live-app-run");
        const application = await LiveApp.boot(composedRoot);
        const queues = await application.container.resolve(QueueManager);
        const NoteJob = await QueueLiveApp.jobClass(composedRoot, "NoteJob");
        const noteFile = joinPath(noteDirectory, "run-until-exit.jsonl");

        await (await queues.tableInstallerFor("database")).install();
        await queues.push(NoteJob, { noteFile: noteFile, label: "run until exit" }, { connection: "database" });

        const worker = await QueueLiveApp.runWorkerUntilItExits(composedRoot, ["--max-jobs=1"]);

        expect(QueueLiveApp.notesIn(noteFile).map((note) => [note.label, note.pid])).toEqual([["run until exit", worker.pid]]);
        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
    }, 60_000);

    liveTest("runWorkerUntilItExits() fails, naming how the worker ended, when it exits any other way than with code 0", async () =>
    {
        await harness.resetOwnSchemas();

        const composedRoot = await QueueLiveApp.compose(harness, "voltis-live-queue-live-app-crash");
        const application = await LiveApp.boot(composedRoot);
        const queues = await application.container.resolve(QueueManager);
        const ProcCrashingFailedHookJob = await QueueLiveApp.jobClass(composedRoot, "ProcCrashingFailedHookJob");
        const noteFile = joinPath(noteDirectory, "run-until-crash.jsonl");

        await (await queues.tableInstallerFor("database")).install();
        // Its failed() hook kills the worker that runs it.
        await queues.push(ProcCrashingFailedHookJob, { noteFile: noteFile }, { connection: "database" });

        await expect(QueueLiveApp.runWorkerUntilItExits(composedRoot, ["--max-jobs=1"]))
            .rejects.toThrow("exited with code null and signal SIGKILL");
    }, 60_000);

    liveTest("a job class the test asks for that the fixture lacks is refused, naming it", async () =>
    {
        const composedRoot = await QueueLiveApp.compose(harness, "voltis-live-queue-live-app");

        await expect(QueueLiveApp.jobClass(composedRoot, "NoSuchJob")).rejects.toThrow("has no probe job 'NoSuchJob'");
    });
});
