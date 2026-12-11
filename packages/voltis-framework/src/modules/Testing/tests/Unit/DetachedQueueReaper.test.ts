import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { QueuePidFile } from "#voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "#voltis/modules/Queue/Supervisor/QueueStatusFile";
import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";
import { waitUntil } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { DetachedQueueReaper } from "#voltis/modules/Testing/Internal/Queue/DetachedQueueReaper";
import { TestQueueSnapshots } from "#voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * The teardown the queue's live suites rely on so that no supervisor
 * started with `queue:start`, in a session of its own, outlives its test.
 * A reaper that missed a worker would leave it taking jobs from the live
 * schema into the next file; one that killed past what the files name
 * could end a process the test never started.
 *
 * The supervisor here is a stand-in: a detached script that starts two
 * children and records only one of them, as a supervisor that crashed
 * before recording a worker leaves things. Both children are in its
 * process group, unless a case has the recorded one leave it.
 */
type StandIn = {
    readonly supervisorPid: number;
    readonly recordedWorkerPid: number;
    readonly unrecordedWorkerPid: number;
};

/** The argument that has the stand-in start the worker it records in a session, and so a process group, of its own. */
const RECORDED_WORKER_LEAVES_GROUP = "recorded-worker-leaves-group";

const STAND_IN_SCRIPT =
    `const recorded = Bun.spawn(["sleep", "60"], { detached: process.argv[2] === "${RECORDED_WORKER_LEAVES_GROUP}" });\n` +
    "const unrecorded = Bun.spawn([\"sleep\", \"60\"]);\n" +
    "console.log(JSON.stringify({ recorded: recorded.pid, unrecorded: unrecorded.pid }));\n" +
    "setInterval(() => {}, 1000);\n";

const signaller = new ProcessSignaller();
const startedPids: number[] = [];
let applicationRoot: string;

beforeEach(async () =>
{
    applicationRoot = await mkdtemp(joinPath(tmpdir(), "voltis-queue-reaper-"));
});

afterEach(async () =>
{
    for (const pid of startedPids.splice(0))
    {
        if (signaller.isAlive(pid))
        {
            signaller.kill(pid);
        }
    }

    await rm(applicationRoot, { recursive: true, force: true });
});

/** Starts the stand-in supervisor in a session of its own, and waits for it to name its two children. */
async function startStandIn(options: { readonly recordedWorkerLeavesGroup: boolean } = { recordedWorkerLeavesGroup: false }): Promise<StandIn>
{
    const scriptPath = joinPath(applicationRoot, "stand-in.ts");
    const scriptArguments = options.recordedWorkerLeavesGroup ? [RECORDED_WORKER_LEAVES_GROUP] : [];

    await writeFile(scriptPath, STAND_IN_SCRIPT, "utf-8");

    const supervisor = Bun.spawn(
        [process.execPath, scriptPath, ...scriptArguments],
        { detached: true, stdin: "ignore", stdout: "pipe", stderr: "ignore" }
    );
    const reader = supervisor.stdout.getReader();
    const { value } = await reader.read();

    reader.releaseLock();

    const children = JSON.parse(new TextDecoder("utf-8").decode(value)) as { readonly recorded: number; readonly unrecorded: number };

    startedPids.push(supervisor.pid, children.recorded, children.unrecorded);

    return { supervisorPid: supervisor.pid, recordedWorkerPid: children.recorded, unrecordedWorkerPid: children.unrecorded };
}

/** Writes the queue files a supervisor of `supervisorPid` running worker `workerPid` writes. */
function writeQueueFiles(supervisorPid: number, workerPid: number): void
{
    new QueuePidFile(applicationRoot).write(supervisorPid);
    new QueueStatusFile(applicationRoot).write(TestQueueSnapshots.of({
        pid: supervisorPid,
        workers: [TestQueueSnapshots.worker(1, { pid: workerPid })],
    }));
}

describe("DetachedQueueReaper", () =>
{
    test("kills the recorded supervisor's process group, with the worker it never recorded, then the recorded worker that left the group, and removes the files", async () =>
    {
        // The recorded worker is outside the group, so only the reaper's
        // kill of each recorded worker can reach it, and the pids the reap
        // answers do not depend on how soon the group's kill ends a worker
        // still in it.
        const standIn = await startStandIn({ recordedWorkerLeavesGroup: true });

        writeQueueFiles(standIn.supervisorPid, standIn.recordedWorkerPid);
        DetachedQueueReaper.registerRoot(applicationRoot);

        const killedPids = await DetachedQueueReaper.reapAll();

        // The unrecorded worker goes with its supervisor's process group.
        await waitUntil(() => signaller.isAlive(standIn.unrecordedWorkerPid) === false, "the unrecorded worker has gone");

        expect(killedPids).toEqual([standIn.supervisorPid, standIn.recordedWorkerPid]);
        expect(signaller.isAlive(standIn.supervisorPid)).toBe(false);
        expect(signaller.isAlive(standIn.recordedWorkerPid)).toBe(false);
        expect(existsSync(new QueuePidFile(applicationRoot).path)).toBe(false);
        expect(existsSync(new QueueStatusFile(applicationRoot).path)).toBe(false);
    }, 15_000);

    test("regression: a status file that cannot be read never stops the supervisor's process group being killed", async () =>
    {
        // The reap read the status file before it killed anything, so a
        // read that threw left a live supervisor running.
        const standIn = await startStandIn();

        new QueuePidFile(applicationRoot).write(standIn.supervisorPid);
        mkdirSync(new QueueStatusFile(applicationRoot).path, { recursive: true });
        DetachedQueueReaper.registerRoot(applicationRoot);

        const killedPids = await DetachedQueueReaper.reapAll();

        await waitUntil(() => signaller.isAlive(standIn.unrecordedWorkerPid) === false, "the group's other process has gone");

        expect(killedPids).toEqual([standIn.supervisorPid]);
        expect(signaller.isAlive(standIn.supervisorPid)).toBe(false);
        expect(signaller.isAlive(standIn.recordedWorkerPid)).toBe(false);
        expect(existsSync(new QueuePidFile(applicationRoot).path)).toBe(false);
    }, 15_000);

    test("a status file that holds no snapshot still has the supervisor's process group killed, and the reap warns that it could not read the workers from it", async () =>
    {
        const standIn = await startStandIn();
        const warnSpy = spyOn(console, "warn").mockImplementation(() => undefined);

        try
        {
            new QueuePidFile(applicationRoot).write(standIn.supervisorPid);
            await writeFile(new QueueStatusFile(applicationRoot).path, "{ half a snapshot", "utf-8");
            DetachedQueueReaper.registerRoot(applicationRoot);

            const killedPids = await DetachedQueueReaper.reapAll();

            await waitUntil(() => signaller.isAlive(standIn.unrecordedWorkerPid) === false, "the group's other process has gone");

            expect(killedPids).toEqual([standIn.supervisorPid]);
            expect(signaller.isAlive(standIn.recordedWorkerPid)).toBe(false);
            expect(warnSpy.mock.calls.map((call) => String(call[0]))).toEqual([
                expect.stringContaining("could not kill the workers the status file records") as unknown as string,
            ]);
            expect(String(warnSpy.mock.calls[0]?.[0])).toContain("the status file cannot be read: its contents are not valid JSON");
            expect(existsSync(new QueueStatusFile(applicationRoot).path)).toBe(false);
        }
        finally
        {
            warnSpy.mockRestore();
        }
    }, 15_000);

    test("a root whose files name processes that have gone is cleared, killing nothing", async () =>
    {
        const goneProcess = Bun.spawn(["true"]);

        await goneProcess.exited;
        writeQueueFiles(goneProcess.pid, goneProcess.pid);
        DetachedQueueReaper.registerRoot(applicationRoot);

        expect(await DetachedQueueReaper.reapAll()).toEqual([]);
        expect(existsSync(new QueuePidFile(applicationRoot).path)).toBe(false);
        expect(existsSync(new QueueStatusFile(applicationRoot).path)).toBe(false);
    });

    test("a registered root with no queue files is a no-op, and the roots are forgotten once reaped", async () =>
    {
        DetachedQueueReaper.registerRoot(applicationRoot);

        expect(await DetachedQueueReaper.reapAll()).toEqual([]);

        const standIn = await startStandIn();

        writeQueueFiles(standIn.supervisorPid, standIn.recordedWorkerPid);

        // Nothing is registered any more, so the new files are left alone.
        expect(await DetachedQueueReaper.reapAll()).toEqual([]);
        expect(signaller.isAlive(standIn.supervisorPid)).toBe(true);
    }, 15_000);
});
