import { existsSync, readFileSync, statSync } from "node:fs";

import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { QueueStatusSnapshot, WorkerSlotSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";

/**
 * The instance files a queue supervisor leaves in an app root, read as a
 * process suite reads them after `queue:start`, `queue:stop` or a kill:
 * the status file, the lock's pid, and the capture log the supervisor and
 * its workers write their raw output to. The paths come from
 * `QueueStatusFile`, `QueuePidFile` and `QueueCaptureLog`, so a suite
 * reads exactly the files the commands read.
 *
 * The status file and the lock are read through those classes too. A
 * status file that is there but cannot be read as a status fails the
 * case, naming why, as the commands refuse to act on one; a lock that
 * names no plausible pid reads as no lock, as it does for the commands.
 */
export class QueueInstanceFiles
{
    public static readonly displayName: string = "QueueInstanceFiles";

    /**
     * The status file as the supervisor last wrote it, or `null` when
     * there is none. One that is there but does not read as a status
     * fails the case, naming why: no supervisor writes one.
     */
    public static statusOf(applicationRoot: string): QueueStatusSnapshot | null
    {
        const statusFile = new QueueStatusFile(applicationRoot);
        const statusReading = statusFile.read();

        switch (statusReading.outcome)
        {
            case "missing":
                return null;
            case "unreadable":
                throw new Error(`The queue status file at '${statusFile.path}' cannot be read: ${statusReading.reason}.`);
            case "read":
                return statusReading.snapshot;
        }
    }

    /** The status file, failing the case when there is none, or it does not read as a status. */
    public static requireStatusOf(applicationRoot: string): QueueStatusSnapshot
    {
        const snapshot = QueueInstanceFiles.statusOf(applicationRoot);

        if (snapshot === null)
        {
            throw new Error(`The queue status file at '${new QueueStatusFile(applicationRoot).path}' is missing.`);
        }

        return snapshot;
    }

    /** The pid the supervisor's lock names, or `null` when there is no lock, or it names no plausible pid. */
    public static lockPidOf(applicationRoot: string): number | null
    {
        return new QueuePidFile(applicationRoot).read();
    }

    /**
     * Everything the supervisor, its workers and any check have written
     * to the queue's capture log so far; empty before the first write.
     */
    public static captureLogTextOf(applicationRoot: string): string
    {
        const capturePath = new QueueCaptureLog(applicationRoot).path;

        return existsSync(capturePath) ? readFileSync(capturePath, "utf-8") : "";
    }

    /** The capture log's size in bytes, 0 before anything has written to it: the offset to read what a later run adds. */
    public static captureLogSizeOf(applicationRoot: string): number
    {
        const capturePath = new QueueCaptureLog(applicationRoot).path;

        return existsSync(capturePath) ? statSync(capturePath).size : 0;
    }

    /**
     * What the capture log gained after `byteOffset`, from
     * {@link captureLogSizeOf}, decoded as UTF-8. The offset counts bytes,
     * so the cut is made in the bytes, before decoding: a cut in the
     * decoded text would be off by one for each character before it that
     * takes more than one byte.
     */
    public static captureLogTextAfter(applicationRoot: string, byteOffset: number): string
    {
        const capturePath = new QueueCaptureLog(applicationRoot).path;

        return existsSync(capturePath) ? readFileSync(capturePath).subarray(byteOffset).toString("utf8") : "";
    }

    /** The pid of every slot's worker, in slot order, failing the case when a slot has no worker running. */
    public static workerPidsOf(snapshot: QueueStatusSnapshot): readonly number[]
    {
        return snapshot.workers.map((worker) => QueueInstanceFiles.workerPidIn(worker));
    }

    /**
     * The pid of the worker in `slot`, failing the case when the slot has
     * none, so no pid is ever made up: signal 0 or SIGKILL sent to pid 0
     * would reach the test runner's whole process group.
     */
    public static workerPidIn(slot: WorkerSlotSnapshot): number
    {
        if (slot.pid === null)
        {
            throw new Error(`Slot ${slot.slot} has no worker running: ${Bun.inspect(slot)}`);
        }

        return slot.pid;
    }
}
