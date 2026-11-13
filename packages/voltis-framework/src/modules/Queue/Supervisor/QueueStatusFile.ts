import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";

import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { QueueStartOptions } from "@voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import type {
    QueueStatusSnapshot,
    WorkerExitRecord,
    WorkerSlotSnapshot,
} from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { PrototypeSafeJson } from "@voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";

/**
 * The supervisor's status file, `storage/framework/queue.status.json`:
 * written when the supervisor starts, again whenever one of its workers
 * changes state, and on a heartbeat, and removed when the supervisor has
 * stopped. `queue:start` reads it to know when every worker is taking
 * jobs, and `queue:status`, `queue:stop` and `queue:restart` read it to
 * show and manage the workers.
 *
 * Writes are atomic (a temporary file, then a rename), so a reader never
 * sees half a snapshot. The file is user-writable state, so a read
 * validates every field to its domain and rebuilds the snapshot field by
 * field: a missing file, and contents that are not a snapshot this class
 * could have written, read as `null`, while any other failure to read the
 * file (a directory at its path, a file it may not read) is thrown, since
 * `queue:stop` takes `null` to mean the supervisor removed its file.
 */
export class QueueStatusFile
{
    public static readonly displayName: string = "QueueStatusFile";

    private static readonly SLOT_STATES: ReadonlySet<unknown> = new Set<unknown>(Object.values(WorkerSlotState));

    /** POSIX exit codes run from 0 to 255. */
    private static readonly MAXIMUM_EXIT_CODE: number = 255;

    private readonly absolutePath: string;

    public constructor(basePath: string)
    {
        this.absolutePath = joinPath(basePath, "storage", "framework", "queue.status.json");
    }

    public get path(): string
    {
        return this.absolutePath;
    }

    public read(): QueueStatusSnapshot | null
    {
        let rawContents: string;

        try
        {
            rawContents = readFileSync(this.absolutePath, "utf-8");
        }
        catch (readError)
        {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return null;
            }

            throw readError;
        }

        let parsedContents: unknown;

        try
        {
            parsedContents = PrototypeSafeJson.parse(rawContents);
        }
        catch
        {
            // A torn, hand-edited or poisoned file is expected input here,
            // and `null` is the reported outcome: readers show that the
            // status is unavailable.
            return null;
        }

        return QueueStatusFile.asSnapshot(parsedContents);
    }

    public write(snapshot: QueueStatusSnapshot): void
    {
        const temporaryPath = `${this.absolutePath}.tmp`;

        mkdirSync(dirname(this.absolutePath), { recursive: true });
        writeFileSync(temporaryPath, `${JSON.stringify(snapshot, null, 4)}\n`, "utf-8");
        renameSync(temporaryPath, this.absolutePath);
    }

    /** Idempotent — removing an already-absent file is a no-op. */
    public remove(): void
    {
        rmSync(this.absolutePath, { force: true });
    }

    /**
     * The snapshot rebuilt from an untrusted parsed value, or `null` when any
     * field is missing or outside what the supervisor could have written.
     * Readers act on these values: `queue:stop` waits `stopBudgetMs` and
     * signals the worker pids, and `queue:restart` starts the recorded
     * options again, so a value that passed here unchecked could hang a
     * stop or signal a process that was never a worker.
     */
    private static asSnapshot(candidate: unknown): QueueStatusSnapshot | null
    {
        if (QueueStatusFile.isRecord(candidate) === false)
        {
            return null;
        }

        const startOptions = QueueStatusFile.asStartOptions(candidate["startOptions"]);
        const workers = QueueStatusFile.asWorkerSlots(candidate["workers"]);

        if (
            QueueStatusFile.isIntegerWithin(candidate["pid"], 1, Number.MAX_SAFE_INTEGER) === false
            || typeof candidate["startedAt"] !== "string"
            || typeof candidate["heartbeatAt"] !== "string"
            || typeof candidate["entry"] !== "string"
            || WorkerStopBudget.isWithinDomain(candidate["stopBudgetMs"]) === false
            || startOptions === null
            || workers === null
            || workers.length !== startOptions.workers
        )
        {
            return null;
        }

        return {
            pid: candidate["pid"] as number,
            startedAt: candidate["startedAt"],
            heartbeatAt: candidate["heartbeatAt"],
            entry: candidate["entry"],
            stopBudgetMs: candidate["stopBudgetMs"] as number,
            startOptions: startOptions,
            workers: workers,
        };
    }

    private static asStartOptions(candidate: unknown): QueueStartOptions | null
    {
        if (QueueStatusFile.isRecord(candidate) === false)
        {
            return null;
        }

        const maximumSeconds = Math.floor(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS / 1000);

        if (
            QueueStatusFile.isIntegerWithin(candidate["workers"], 1, Number.MAX_SAFE_INTEGER) === false
            || QueueStatusFile.isStringOrNull(candidate["connection"]) === false
            || QueueStatusFile.isStringOrNull(candidate["queues"]) === false
            || QueueStatusFile.isIntegerWithinOrNull(candidate["maxJobs"], 1, Number.MAX_SAFE_INTEGER) === false
            || QueueStatusFile.isIntegerWithinOrNull(candidate["maxSeconds"], 1, maximumSeconds) === false
        )
        {
            return null;
        }

        return {
            workers: candidate["workers"] as number,
            connection: candidate["connection"] as string | null,
            queues: candidate["queues"] as string | null,
            maxJobs: candidate["maxJobs"] as number | null,
            maxSeconds: candidate["maxSeconds"] as number | null,
        };
    }

    /** The slots, in order, each numbered by its position from 1, or `null`. */
    private static asWorkerSlots(candidate: unknown): readonly WorkerSlotSnapshot[] | null
    {
        if (Array.isArray(candidate) === false)
        {
            return null;
        }

        const slots: WorkerSlotSnapshot[] = [];

        for (const [index, slotCandidate] of candidate.entries())
        {
            const slot = QueueStatusFile.asWorkerSlot(slotCandidate, index + 1);

            if (slot === null)
            {
                return null;
            }

            slots.push(slot);
        }

        return slots;
    }

    private static asWorkerSlot(candidate: unknown, expectedSlot: number): WorkerSlotSnapshot | null
    {
        if (QueueStatusFile.isRecord(candidate) === false)
        {
            return null;
        }

        const lastExit = candidate["lastExit"] === null ? null : QueueStatusFile.asExitRecord(candidate["lastExit"]);

        if (
            candidate["slot"] !== expectedSlot
            || QueueStatusFile.isIntegerWithinOrNull(candidate["pid"], 1, Number.MAX_SAFE_INTEGER) === false
            || QueueStatusFile.SLOT_STATES.has(candidate["state"]) === false
            || QueueStatusFile.isIntegerWithin(candidate["restarts"], 0, Number.MAX_SAFE_INTEGER) === false
            || QueueStatusFile.isStringOrNull(candidate["restartsAt"]) === false
            || (candidate["lastExit"] !== null && lastExit === null)
        )
        {
            return null;
        }

        return {
            slot: expectedSlot,
            pid: candidate["pid"] as number | null,
            state: candidate["state"] as WorkerSlotState,
            restarts: candidate["restarts"] as number,
            restartsAt: candidate["restartsAt"] as string | null,
            lastExit: lastExit,
        };
    }

    private static asExitRecord(candidate: unknown): WorkerExitRecord | null
    {
        if (
            QueueStatusFile.isRecord(candidate) === false
            || QueueStatusFile.isIntegerWithinOrNull(candidate["code"], 0, QueueStatusFile.MAXIMUM_EXIT_CODE) === false
            || QueueStatusFile.isStringOrNull(candidate["signal"]) === false
            || typeof candidate["at"] !== "string"
        )
        {
            return null;
        }

        return {
            code: candidate["code"] as number | null,
            signal: candidate["signal"] as string | null,
            at: candidate["at"],
        };
    }

    private static isRecord(value: unknown): value is Record<string, unknown>
    {
        return typeof value === "object" && value !== null && Array.isArray(value) === false;
    }

    private static isStringOrNull(value: unknown): boolean
    {
        return value === null || typeof value === "string";
    }

    private static isIntegerWithinOrNull(value: unknown, minimum: number, maximum: number): boolean
    {
        return value === null || QueueStatusFile.isIntegerWithin(value, minimum, maximum);
    }

    /** True when the value is a safe integer inside [minimum, maximum]. */
    private static isIntegerWithin(value: unknown, minimum: number, maximum: number): boolean
    {
        return typeof value === "number"
            && Number.isSafeInteger(value)
            && value >= minimum
            && value <= maximum;
    }
}
