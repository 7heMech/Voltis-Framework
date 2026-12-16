import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";

import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { WorkerSlotState } from "#voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueInstanceFileGuard } from "#voltis/modules/Queue/Supervisor/QueueInstanceFileGuard";
import { WorkerStopBudget } from "#voltis/modules/Queue/Supervisor/WorkerStopBudget";
import type { QueueStartOptions } from "#voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import type { QueueStatusFileReading } from "#voltis/modules/Queue/Supervisor/Types/QueueStatusFileReading";
import type {
    QueueStatusSnapshot,
    WorkerExitRecord,
    WorkerSlotSnapshot,
} from "#voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { DangerousJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";

/**
 * A value read from the file that was refused. `reason` names the field
 * and what was wrong with it, such as "its 'workers[0].pid' is missing",
 * and the commands show it after "The status file at <path> cannot be
 * read:".
 */
type Refusal = { readonly verdict: "refused"; readonly reason: string };

/** A value read from the file, judged: accepted, or refused with the reason. */
type Judged<ValueType> = { readonly verdict: "accepted"; readonly value: ValueType } | Refusal;

/** Whether every field in a group of checks was accepted, or the refusal of the first that was not. */
type Verdict = { readonly verdict: "accepted" } | Refusal;

/** One field of the file, and whether its value is within the field's domain. */
type FieldCheck = {
    /** Where the field sits in the snapshot, as `workers[0].pid`. */
    readonly fieldPath: string;
    readonly value: unknown;
    /**
     * The values the field accepts, such as "a whole number from 1 to
     * 9007199254740991". A refusal reads "its '<fieldPath>' must be
     * <expectation>", so it is written to complete that sentence.
     */
    readonly expectation: string;
    readonly isAccepted: boolean;
};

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
 * decodes its bytes with a fatal UTF-8 decoder (a leading byte order mark
 * is dropped), validates every field to its domain and rebuilds the
 * snapshot field by field. A read answers `missing` when there is no
 * file, and `unreadable`, with the reason, when the file holds anything
 * this class could not have written, so a reader never takes a file it
 * cannot read for one a supervisor removed. Something other than a
 * regular file at the path, such as a directory, and a file the
 * filesystem refuses to read, throw {@link QueueInstanceFileError} naming
 * the path.
 */
export class QueueStatusFile
{
    public static readonly displayName: string = "QueueStatusFile";

    private static readonly SLOT_STATES: ReadonlySet<unknown> = new Set<unknown>(Object.values(WorkerSlotState));

    /** POSIX exit codes run from 0 to 255. */
    private static readonly MAXIMUM_EXIT_CODE: number = 255;

    private static readonly UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });

    private static readonly PROCESS_ID: string = `a process id: a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`;

    private readonly absolutePath: string;

    public constructor(basePath: string)
    {
        this.absolutePath = joinPath(basePath, "storage", "framework", "queue.status.json");
    }

    public get path(): string
    {
        return this.absolutePath;
    }

    public read(): QueueStatusFileReading
    {
        // Judged before the read: a named pipe at the path would block it.
        QueueInstanceFileGuard.assertFileOrNothingAt(this.absolutePath, "status-file");

        let rawBytes: Buffer;

        try
        {
            rawBytes = readFileSync(this.absolutePath);
        }
        catch (readError)
        {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return { outcome: "missing" };
            }

            throw QueueInstanceFileGuard.readFailureAt(this.absolutePath, "status-file", readError);
        }

        let rawContents: string;

        try
        {
            rawContents = QueueStatusFile.UTF8_DECODER.decode(rawBytes);
        }
        catch
        {
            // Bytes that are not UTF-8 are expected input here, as a hand
            // edit in another encoding leaves them, and the reading says so.
            return { outcome: "unreadable", reason: "its contents are not valid UTF-8" };
        }

        let parsedContents: unknown;

        try
        {
            parsedContents = PrototypeSafeJson.parse(rawContents);
        }
        catch (parseError)
        {
            return { outcome: "unreadable", reason: QueueStatusFile.describeParseFailure(parseError) };
        }

        const snapshot = QueueStatusFile.asSnapshot(parsedContents);

        return snapshot.verdict === "accepted"
            ? { outcome: "read", snapshot: snapshot.value }
            : { outcome: "unreadable", reason: snapshot.reason };
    }

    public write(snapshot: QueueStatusSnapshot): void
    {
        const temporaryPath = `${this.absolutePath}.tmp`;

        mkdirSync(dirname(this.absolutePath), { recursive: true });
        writeFileSync(temporaryPath, `${JSON.stringify(snapshot, null, 4)}\n`, "utf-8");

        try
        {
            renameSync(temporaryPath, this.absolutePath);
        }
        catch (renameError)
        {
            // A directory at the path refuses the rename with a bare EISDIR
            // that names no path: the guard names the path, and what to remove.
            QueueInstanceFileGuard.assertFileOrNothingAt(this.absolutePath, "status-file");

            throw renameError;
        }
    }

    /**
     * Throws {@link QueueInstanceFileError} when something other than a
     * regular file, such as a directory, is at the status file's path,
     * where a supervisor could not write its status.
     */
    public assertPathHoldsAFileOrNothing(): void
    {
        QueueInstanceFileGuard.assertFileOrNothingAt(this.absolutePath, "status-file");
    }

    /** Idempotent — removing an already-absent file is a no-op. */
    public remove(): void
    {
        rmSync(this.absolutePath, { force: true });
    }

    /** Why text that did not parse is refused. A parser's own message is left out, since it can quote the file. */
    private static describeParseFailure(parseError: unknown): string
    {
        if (parseError instanceof DangerousJsonKeyError)
        {
            return `it holds a '${parseError.keyName}' key that could pollute object prototypes, so nothing in it is used`;
        }

        if (parseError instanceof SyntaxError)
        {
            return "its contents are not valid JSON";
        }

        return `its contents could not be parsed: ${ThrownValueDescriber.messageOf(parseError)}`;
    }

    /**
     * The snapshot rebuilt from an untrusted parsed value, or the reason it
     * is refused when any field is missing or outside what the supervisor
     * could have written. Readers act on these values: `queue:stop` waits
     * `stopBudgetMs` and signals the worker pids, and `queue:restart`
     * starts the recorded options again, so a value that passed here
     * unchecked could hang a stop or signal a process that was never a
     * worker.
     */
    private static asSnapshot(candidate: unknown): Judged<QueueStatusSnapshot>
    {
        if (QueueStatusFile.isRecord(candidate) === false)
        {
            return { verdict: "refused", reason: "its contents are not a JSON object" };
        }

        const fieldRefusal = QueueStatusFile.firstRefusalOf([
            {
                fieldPath: "pid",
                value: candidate["pid"],
                expectation: QueueStatusFile.PROCESS_ID,
                isAccepted: QueueStatusFile.isIntegerWithin(candidate["pid"], 1, Number.MAX_SAFE_INTEGER),
            },
            ...["startedAt", "heartbeatAt", "entry"].map((fieldName): FieldCheck => ({
                fieldPath: fieldName,
                value: candidate[fieldName],
                expectation: "text",
                isAccepted: typeof candidate[fieldName] === "string",
            })),
            {
                fieldPath: "stopBudgetMs",
                value: candidate["stopBudgetMs"],
                expectation: `a whole number of milliseconds from 1 to ${WorkerStopBudget.MAXIMUM_MS}`,
                isAccepted: WorkerStopBudget.isWithinDomain(candidate["stopBudgetMs"]),
            },
        ]);

        if (fieldRefusal.verdict === "refused")
        {
            return fieldRefusal;
        }

        const startOptions = QueueStatusFile.asStartOptions(candidate["startOptions"]);

        if (startOptions.verdict === "refused")
        {
            return startOptions;
        }

        const workers = QueueStatusFile.asWorkerSlots(candidate["workers"]);

        if (workers.verdict === "refused")
        {
            return workers;
        }

        if (workers.value.length !== startOptions.value.workers)
        {
            return {
                verdict: "refused",
                reason: `its 'workers' lists ${workers.value.length} slot(s), but its 'startOptions.workers' records ` +
                    `${startOptions.value.workers}`,
            };
        }

        return {
            verdict: "accepted",
            value: {
                pid: candidate["pid"] as number,
                startedAt: candidate["startedAt"] as string,
                heartbeatAt: candidate["heartbeatAt"] as string,
                entry: candidate["entry"] as string,
                stopBudgetMs: candidate["stopBudgetMs"] as number,
                startOptions: startOptions.value,
                workers: workers.value,
            },
        };
    }

    private static asStartOptions(candidate: unknown): Judged<QueueStartOptions>
    {
        if (QueueStatusFile.isRecord(candidate) === false)
        {
            return QueueStatusFile.refusalOf({ fieldPath: "startOptions", value: candidate, expectation: "an object", isAccepted: false });
        }

        const maximumSeconds = Math.floor(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS / 1000);
        const fieldRefusal = QueueStatusFile.firstRefusalOf([
            {
                fieldPath: "startOptions.workers",
                value: candidate["workers"],
                expectation: `a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`,
                isAccepted: QueueStatusFile.isIntegerWithin(candidate["workers"], 1, Number.MAX_SAFE_INTEGER),
            },
            ...["connection", "queues"].map((fieldName): FieldCheck => ({
                fieldPath: `startOptions.${fieldName}`,
                value: candidate[fieldName],
                expectation: "null or text",
                isAccepted: QueueStatusFile.isStringOrNull(candidate[fieldName]),
            })),
            {
                fieldPath: "startOptions.maxJobs",
                value: candidate["maxJobs"],
                expectation: `null or a whole number from 1 to ${Number.MAX_SAFE_INTEGER}`,
                isAccepted: QueueStatusFile.isIntegerWithinOrNull(candidate["maxJobs"], 1, Number.MAX_SAFE_INTEGER),
            },
            {
                fieldPath: "startOptions.maxSeconds",
                value: candidate["maxSeconds"],
                expectation: `null or a whole number of seconds from 1 to ${maximumSeconds}`,
                isAccepted: QueueStatusFile.isIntegerWithinOrNull(candidate["maxSeconds"], 1, maximumSeconds),
            },
        ]);

        if (fieldRefusal.verdict === "refused")
        {
            return fieldRefusal;
        }

        return {
            verdict: "accepted",
            value: {
                workers: candidate["workers"] as number,
                connection: candidate["connection"] as string | null,
                queues: candidate["queues"] as string | null,
                maxJobs: candidate["maxJobs"] as number | null,
                maxSeconds: candidate["maxSeconds"] as number | null,
            },
        };
    }

    /** The slots, in order, each numbered by its position from 1, or the reason the first bad one is refused. */
    private static asWorkerSlots(candidate: unknown): Judged<readonly WorkerSlotSnapshot[]>
    {
        if (Array.isArray(candidate) === false)
        {
            return QueueStatusFile.refusalOf({ fieldPath: "workers", value: candidate, expectation: "a list of worker slots", isAccepted: false });
        }

        const slots: WorkerSlotSnapshot[] = [];

        for (const [index, slotCandidate] of candidate.entries())
        {
            const slot = QueueStatusFile.asWorkerSlot(slotCandidate, index);

            if (slot.verdict === "refused")
            {
                return slot;
            }

            slots.push(slot.value);
        }

        return { verdict: "accepted", value: slots };
    }

    private static asWorkerSlot(candidate: unknown, index: number): Judged<WorkerSlotSnapshot>
    {
        const slotPath = `workers[${index}]`;

        if (QueueStatusFile.isRecord(candidate) === false)
        {
            return QueueStatusFile.refusalOf({ fieldPath: slotPath, value: candidate, expectation: "an object", isAccepted: false });
        }

        const expectedSlot = index + 1;
        const fieldRefusal = QueueStatusFile.firstRefusalOf([
            {
                fieldPath: `${slotPath}.slot`,
                value: candidate["slot"],
                expectation: `${expectedSlot}, its position in the list, counted from 1`,
                isAccepted: candidate["slot"] === expectedSlot,
            },
            {
                fieldPath: `${slotPath}.pid`,
                value: candidate["pid"],
                expectation: `null or ${QueueStatusFile.PROCESS_ID}`,
                isAccepted: QueueStatusFile.isIntegerWithinOrNull(candidate["pid"], 1, Number.MAX_SAFE_INTEGER),
            },
            {
                fieldPath: `${slotPath}.state`,
                value: candidate["state"],
                expectation: `one of the worker states: ${Object.values(WorkerSlotState).join(", ")}`,
                isAccepted: QueueStatusFile.SLOT_STATES.has(candidate["state"]),
            },
            {
                fieldPath: `${slotPath}.restarts`,
                value: candidate["restarts"],
                expectation: `a whole number from 0 to ${Number.MAX_SAFE_INTEGER}`,
                isAccepted: QueueStatusFile.isIntegerWithin(candidate["restarts"], 0, Number.MAX_SAFE_INTEGER),
            },
            {
                fieldPath: `${slotPath}.restartsAt`,
                value: candidate["restartsAt"],
                expectation: "null or text",
                isAccepted: QueueStatusFile.isStringOrNull(candidate["restartsAt"]),
            },
            {
                fieldPath: `${slotPath}.lastExit`,
                value: candidate["lastExit"],
                expectation: "null or an object",
                isAccepted: candidate["lastExit"] === null || QueueStatusFile.isRecord(candidate["lastExit"]),
            },
        ]);

        if (fieldRefusal.verdict === "refused")
        {
            return fieldRefusal;
        }

        const lastExit = QueueStatusFile.isRecord(candidate["lastExit"])
            ? QueueStatusFile.asExitRecord(candidate["lastExit"], `${slotPath}.lastExit`)
            : { verdict: "accepted" as const, value: null };

        if (lastExit.verdict === "refused")
        {
            return lastExit;
        }

        return {
            verdict: "accepted",
            value: {
                slot: expectedSlot,
                pid: candidate["pid"] as number | null,
                state: candidate["state"] as WorkerSlotState,
                restarts: candidate["restarts"] as number,
                restartsAt: candidate["restartsAt"] as string | null,
                lastExit: lastExit.value,
            },
        };
    }

    private static asExitRecord(candidate: Record<string, unknown>, exitPath: string): Judged<WorkerExitRecord>
    {
        const fieldRefusal = QueueStatusFile.firstRefusalOf([
            {
                fieldPath: `${exitPath}.code`,
                value: candidate["code"],
                expectation: `null or an exit code from 0 to ${QueueStatusFile.MAXIMUM_EXIT_CODE}`,
                isAccepted: QueueStatusFile.isIntegerWithinOrNull(candidate["code"], 0, QueueStatusFile.MAXIMUM_EXIT_CODE),
            },
            {
                fieldPath: `${exitPath}.signal`,
                value: candidate["signal"],
                expectation: "null or text",
                isAccepted: QueueStatusFile.isStringOrNull(candidate["signal"]),
            },
            {
                fieldPath: `${exitPath}.at`,
                value: candidate["at"],
                expectation: "text",
                isAccepted: typeof candidate["at"] === "string",
            },
        ]);

        if (fieldRefusal.verdict === "refused")
        {
            return fieldRefusal;
        }

        return {
            verdict: "accepted",
            value: {
                code: candidate["code"] as number | null,
                signal: candidate["signal"] as string | null,
                at: candidate["at"] as string,
            },
        };
    }

    /** The first check that failed, as its refusal, or `accepted` when every one held. */
    private static firstRefusalOf(checks: readonly FieldCheck[]): Verdict
    {
        const failedCheck = checks.find((check) => check.isAccepted === false);

        return failedCheck === undefined ? { verdict: "accepted" } : QueueStatusFile.refusalOf(failedCheck);
    }

    /** A field that is absent says so; any other refused value says what the field must be. */
    private static refusalOf(check: FieldCheck): Refusal
    {
        return {
            verdict: "refused",
            reason: check.value === undefined
                ? `its '${check.fieldPath}' is missing`
                : `its '${check.fieldPath}' must be ${check.expectation}`,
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
