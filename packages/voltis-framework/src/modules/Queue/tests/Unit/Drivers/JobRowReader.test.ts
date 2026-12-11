import { describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { JobRowReader } from "#voltis/modules/Queue/Drivers/Database/JobRowReader";
import type { ReservedJobRow } from "#voltis/modules/Queue/Drivers/Database/Types/ReservedJobRow";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";
import type { JobReservation } from "#voltis/modules/Queue/Types/JobReservation";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * `JobRowReader` turns the row a reservation hands back into what a worker
 * acts on. A row comes from outside the process (anyone with access to the
 * table can edit it), so every field is judged to the domain its consumers
 * can carry: a count the worker compares, a timeout a timer arms, a backoff
 * that dates the next attempt, a time an `Instant` holds. A row that fails
 * answers `invalid`, with the lease the reservation already took, so the
 * worker can fail it rather than leave it stuck, and the problem names the
 * columns, never their values, since a value can be anything a person typed.
 *
 * The payload is the one field passed on unjudged: the job payload codec
 * judges it when the job runs, against the job's own expectations.
 *
 * The reader also says what the worker does with the job (`JobDisposition`),
 * from how its last worker ended. These cases craft rows directly; the live
 * Reservation suite shows Postgres handing back the same shapes.
 */

const WORKER_ID = "worker-7";

/** The epoch milliseconds of the times a valid row carries. */
const AVAILABLE_AT_MS = 1_794_312_000_000;
const CREATED_AT_MS = 1_794_311_990_000;

/**
 * Every column the reader judges, in the order it judges them, which is
 * the order a problem names them in.
 */
const JUDGED_COLUMNS = [
    "queue",
    "kind",
    "job",
    "attempts",
    "max_attempts",
    "timeout_ms",
    "backoff",
    "on_lease_lost",
    "run_once",
    "started_at",
    "wait_ms",
    "last_error",
    "reserved_by",
    "available_at",
    "created_at",
] as const;

type JudgedColumn = typeof JUDGED_COLUMNS[number];

/** Which field of a reserved row each column arrives in. */
const ROW_FIELD_OF: Readonly<Record<JudgedColumn, keyof ReservedJobRow>> = {
    queue: "queue",
    kind: "kind",
    job: "job",
    attempts: "attempts",
    max_attempts: "maxAttempts",
    timeout_ms: "timeoutMs",
    backoff: "backoff",
    on_lease_lost: "onLeaseLost",
    run_once: "runOnce",
    started_at: "hasStarted",
    wait_ms: "waitMs",
    last_error: "lastError",
    reserved_by: "previousOwner",
    available_at: "availableAtMs",
    created_at: "createdAtMs",
};

/** A row as a reservation of a healthy, first-time job hands it back. */
function validRow(overrides: Partial<ReservedJobRow> = {}): ReservedJobRow
{
    return {
        id: TestJobEnvelopes.idAt(1),
        queue: "default",
        kind: "job",
        job: TestJobEnvelopes.JOB_KEY,
        payload: { label: "reader" },
        attempts: 1,
        maxAttempts: 3,
        timeoutMs: null,
        backoff: { kind: "fixed", everyMs: 1_000 },
        onLeaseLost: LeaseLost.Retry,
        runOnce: false,
        waitMs: "250",
        lastError: null,
        previousOwner: null,
        hasStarted: false,
        availableAtMs: String(AVAILABLE_AT_MS),
        createdAtMs: String(CREATED_AT_MS),
        ...overrides,
    };
}

function reservationRead(row: ReservedJobRow): JobReservation
{
    const result = JobRowReader.read(row, WORKER_ID);

    if (result.outcome !== "reserved")
    {
        throw new Error(`Expected the row to be read as a reservation, but it was refused: ${result.problem}`);
    }

    return result.reservation;
}

function problemOf(row: ReservedJobRow): string
{
    const result = JobRowReader.read(row, WORKER_ID);

    if (result.outcome !== "invalid")
    {
        throw new Error("Expected the row to be refused, but it was read as a reservation.");
    }

    return result.problem;
}

function problemNaming(columns: readonly string[]): string
{
    return `The row holds values outside their domains in: ${columns.join(", ")}.`;
}

/**
 * An envelope for `dispositionOf()`, as a reservation would build it, with
 * fixed times, since `TestJobEnvelopes.of()` reads the clock for its own.
 */
function envelopeWith(overrides: Partial<QueuedJobEnvelope>): QueuedJobEnvelope
{
    return {
        id: TestJobEnvelopes.idAt(1),
        queue: "default",
        kind: "job",
        job: TestJobEnvelopes.JOB_KEY,
        payload: { label: "reader" },
        attempts: 1,
        maxAttempts: 3,
        timeoutMs: null,
        backoff: { kind: "fixed", everyMs: 1_000 },
        onLeaseLost: LeaseLost.Retry,
        runOnce: false,
        availableAt: Instant.fromEpochMilliseconds(AVAILABLE_AT_MS),
        createdAt: Instant.fromEpochMilliseconds(CREATED_AT_MS),
        ...overrides,
    };
}

type ColumnDomainCase = {
    readonly column: JudgedColumn;
    readonly accepted: readonly { readonly stored: unknown; readonly read: (reservation: JobReservation) => unknown; readonly expected: unknown }[];
    readonly refused: readonly { readonly label: string; readonly stored: unknown }[];
};

const MAXIMUM_COUNTED_ATTEMPTS = QueueValueDomain.MAXIMUM_ATTEMPTS + 1;
const MAXIMUM_TIMER_WINDOW_MS = QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS;
const MAXIMUM_EPOCH_MS = QueueValueDomain.MAXIMUM_EPOCH_MS;

function epochOf(reservation: JobReservation, column: "available_at" | "created_at"): number
{
    return (column === "available_at" ? reservation.envelope.availableAt : reservation.envelope.createdAt).toEpochMilliseconds();
}

function epochTextCases(column: "available_at" | "created_at"): ColumnDomainCase
{
    const readEpoch = (reservation: JobReservation): number => epochOf(reservation, column);

    return {
        column: column,
        accepted: [
            { stored: "0", read: readEpoch, expected: 0 },
            { stored: "-62135596800000", read: readEpoch, expected: -62_135_596_800_000 },
            { stored: String(MAXIMUM_EPOCH_MS), read: readEpoch, expected: MAXIMUM_EPOCH_MS },
            { stored: String(-MAXIMUM_EPOCH_MS), read: readEpoch, expected: -MAXIMUM_EPOCH_MS },
        ],
        refused: [
            { label: "null, which is how a time that is not finite arrives", stored: null },
            { label: "one millisecond past the latest Instant", stored: String(MAXIMUM_EPOCH_MS + 1) },
            { label: "one millisecond before the earliest Instant", stored: String(-MAXIMUM_EPOCH_MS - 1) },
            { label: "digits past 2^53", stored: "9007199254740993" },
            { label: "a fraction", stored: "1.5" },
            { label: "exponent notation", stored: "1e3" },
            { label: "an empty text", stored: "" },
            { label: "a leading plus sign", stored: "+5" },
            { label: "a number rather than its digits", stored: AVAILABLE_AT_MS },
            { label: "Postgres's own timestamp text", stored: "2026-11-10 12:00:00+00" },
        ],
    };
}

const COLUMN_DOMAINS: readonly ColumnDomainCase[] = [
    {
        column: "queue",
        accepted: [
            { stored: "emails", read: (reservation) => reservation.envelope.queue, expected: "emails" },
            // The framework's own queue is a queue a row can hold, though no app may name it.
            { stored: QueueValueDomain.INTERNAL_QUEUE_NAME, read: (reservation) => reservation.envelope.queue, expected: QueueValueDomain.INTERNAL_QUEUE_NAME },
            { stored: "émails-\u{1F642}", read: (reservation) => reservation.envelope.queue, expected: "émails-\u{1F642}" },
        ],
        refused: [
            { label: "an empty name", stored: "" },
            { label: "a comma", stored: "a,b" },
            { label: "a space", stored: "a b" },
            { label: "a NUL", stored: "a\x00b" },
            { label: "a lone surrogate", stored: "a\uD800b" },
            { label: "a zero-width space", stored: "a\u200Bb" },
            { label: "a right-to-left override", stored: "a\u202Eb" },
            { label: "a number", stored: 7 },
            { label: "null", stored: null },
        ],
    },
    {
        column: "kind",
        accepted: [
            { stored: "job", read: (reservation) => reservation.envelope.kind, expected: "job" },
            { stored: "listener", read: (reservation) => reservation.envelope.kind, expected: "listener" },
            { stored: "framework", read: (reservation) => reservation.envelope.kind, expected: "framework" },
        ],
        refused: [
            { label: "a kind the queue does not write", stored: "cron" },
            { label: "a known kind in another case", stored: "Job" },
            { label: "an empty text", stored: "" },
            { label: "null", stored: null },
        ],
    },
    {
        column: "job",
        accepted: [
            { stored: "x", read: (reservation) => reservation.envelope.job, expected: "x" },
        ],
        refused: [
            { label: "an empty key", stored: "" },
            { label: "a number", stored: 1 },
            { label: "null", stored: null },
        ],
    },
    {
        column: "attempts",
        accepted: [
            { stored: 1, read: (reservation) => reservation.envelope.attempts, expected: 1 },
            // One past the largest maxAttempts, which a crash on the last attempt reaches.
            { stored: MAXIMUM_COUNTED_ATTEMPTS, read: (reservation) => reservation.envelope.attempts, expected: MAXIMUM_COUNTED_ATTEMPTS },
        ],
        refused: [
            { label: "zero, since the reservation has already counted one", stored: 0 },
            { label: "negative zero", stored: -0 },
            { label: "a negative count", stored: -1 },
            { label: "one past what a crash on the last attempt reaches", stored: MAXIMUM_COUNTED_ATTEMPTS + 1 },
            { label: "a fraction", stored: 1.5 },
            { label: "NaN", stored: Number.NaN },
            { label: "Infinity", stored: Number.POSITIVE_INFINITY },
            { label: "2^53", stored: 2 ** 53 },
            { label: "its digits as text", stored: "1" },
            { label: "a bigint", stored: 1n },
            { label: "null", stored: null },
        ],
    },
    {
        column: "max_attempts",
        accepted: [
            { stored: 1, read: (reservation) => reservation.envelope.maxAttempts, expected: 1 },
            { stored: QueueValueDomain.MAXIMUM_ATTEMPTS, read: (reservation) => reservation.envelope.maxAttempts, expected: QueueValueDomain.MAXIMUM_ATTEMPTS },
        ],
        refused: [
            { label: "zero", stored: 0 },
            { label: "one past the largest the queue accepts, the integer column's limit", stored: QueueValueDomain.MAXIMUM_ATTEMPTS + 1 },
            { label: "a fraction", stored: 2.5 },
            { label: "NaN", stored: Number.NaN },
            { label: "its digits as text", stored: "3" },
        ],
    },
    {
        column: "timeout_ms",
        accepted: [
            { stored: null, read: (reservation) => reservation.envelope.timeoutMs, expected: null },
            { stored: 1, read: (reservation) => reservation.envelope.timeoutMs, expected: 1 },
            { stored: MAXIMUM_TIMER_WINDOW_MS, read: (reservation) => reservation.envelope.timeoutMs, expected: MAXIMUM_TIMER_WINDOW_MS },
        ],
        refused: [
            { label: "zero, which no timer can mean", stored: 0 },
            { label: "a negative timeout", stored: -1 },
            { label: "one past what a timer can arm", stored: MAXIMUM_TIMER_WINDOW_MS + 1 },
            { label: "a fraction", stored: 1.5 },
            { label: "Infinity", stored: Number.POSITIVE_INFINITY },
            { label: "its digits as text", stored: "5000" },
        ],
    },
    {
        column: "backoff",
        accepted: [
            { stored: { kind: "fixed", everyMs: 0 }, read: (reservation) => reservation.envelope.backoff, expected: { kind: "fixed", everyMs: 0 } },
            {
                stored: { kind: "exponential", fromMs: 500, upToMs: 500 },
                read: (reservation) => reservation.envelope.backoff,
                expected: { kind: "exponential", fromMs: 500, upToMs: 500 },
            },
        ],
        refused: [
            { label: "JSON null", stored: null },
            { label: "a kind as a bare string", stored: "fixed" },
            { label: "an array", stored: [] },
            { label: "an unknown kind", stored: { kind: "linear", stepMs: 5 } },
            { label: "a fixed backoff with no wait", stored: { kind: "fixed" } },
            { label: "a negative wait", stored: { kind: "fixed", everyMs: -1 } },
            { label: "a fractional wait", stored: { kind: "fixed", everyMs: 1.5 } },
            { label: "a wait past 2^53", stored: { kind: "fixed", everyMs: 2 ** 53 } },
            { label: "a wait as text", stored: { kind: "fixed", everyMs: "5" } },
            { label: "an exponential backoff from zero", stored: { kind: "exponential", fromMs: 0, upToMs: 5 } },
            { label: "an exponential backoff whose bounds are out of order", stored: { kind: "exponential", fromMs: 10, upToMs: 5 } },
        ],
    },
    {
        column: "on_lease_lost",
        accepted: [
            { stored: "retry", read: (reservation) => reservation.envelope.onLeaseLost, expected: LeaseLost.Retry },
            { stored: "fail", read: (reservation) => reservation.envelope.onLeaseLost, expected: LeaseLost.Fail },
        ],
        refused: [
            { label: "its constant's name rather than its value", stored: "Retry" },
            { label: "an empty text", stored: "" },
            { label: "null", stored: null },
        ],
    },
    {
        column: "run_once",
        accepted: [
            { stored: true, read: (reservation) => reservation.envelope.runOnce, expected: true },
            { stored: false, read: (reservation) => reservation.envelope.runOnce, expected: false },
        ],
        refused: [
            { label: "a boolean as text", stored: "true" },
            { label: "one", stored: 1 },
            { label: "null", stored: null },
        ],
    },
    {
        column: "started_at",
        accepted: [
            { stored: true, read: (reservation) => reservation.hasStarted, expected: true },
            { stored: false, read: (reservation) => reservation.hasStarted, expected: false },
        ],
        refused: [
            { label: "null", stored: null },
            { label: "Postgres's text for true", stored: "t" },
        ],
    },
    {
        column: "wait_ms",
        accepted: [
            { stored: "0", read: (reservation) => reservation.waitMs, expected: 0 },
            { stored: "007", read: (reservation) => reservation.waitMs, expected: 7 },
            // Past an integer column's range: why wait_ms is an int8.
            { stored: "3000000000", read: (reservation) => reservation.waitMs, expected: 3_000_000_000 },
            { stored: String(Number.MAX_SAFE_INTEGER), read: (reservation) => reservation.waitMs, expected: Number.MAX_SAFE_INTEGER },
        ],
        refused: [
            { label: "one past 2^53 - 1", stored: "9007199254740992" },
            { label: "the int8 column's limit", stored: "9223372036854775807" },
            { label: "a negative wait", stored: "-1" },
            { label: "a fraction", stored: "1.5" },
            { label: "exponent notation", stored: "1e3" },
            { label: "an empty text", stored: "" },
            { label: "a leading space", stored: " 1" },
            { label: "fullwidth digits", stored: "１２" },
            { label: "Arabic-Indic digits", stored: "١٢" },
            { label: "a number rather than its digits", stored: 15_000 },
            { label: "null, which a reservation never leaves", stored: null },
        ],
    },
    {
        column: "last_error",
        accepted: [
            { stored: null, read: (reservation) => reservation.lastError, expected: null },
            { stored: "", read: (reservation) => reservation.lastError, expected: "" },
            { stored: "it failed \u{1F642}", read: (reservation) => reservation.lastError, expected: "it failed \u{1F642}" },
        ],
        refused: [
            { label: "a number", stored: 42 },
            { label: "an object", stored: { message: "it failed" } },
        ],
    },
    {
        column: "reserved_by",
        accepted: [
            { stored: null, read: (reservation) => reservation.previousOwner, expected: null },
            { stored: "host:1234:abc", read: (reservation) => reservation.previousOwner, expected: "host:1234:abc" },
        ],
        refused: [
            { label: "a number", stored: 1234 },
        ],
    },
    epochTextCases("available_at"),
    epochTextCases("created_at"),
];

describe("JobRowReader.read — a row within every domain", () =>
{
    test("is rebuilt field by field into the reservation the worker acts on, its lease the reserving worker's", () =>
    {
        const reservation = reservationRead(validRow({
            queue: "emails",
            kind: "listener",
            attempts: 2,
            maxAttempts: 5,
            timeoutMs: 30_000,
            backoff: { kind: "exponential", fromMs: 1_000, upToMs: 60_000 },
            onLeaseLost: LeaseLost.Fail,
            waitMs: "1500",
            lastError: "the first attempt failed",
        }));

        expect(reservation.lease).toEqual({ jobId: TestJobEnvelopes.idAt(1), workerId: WORKER_ID });
        expect(reservation.envelope).toEqual({
            id: TestJobEnvelopes.idAt(1),
            queue: "emails",
            kind: "listener",
            job: TestJobEnvelopes.JOB_KEY,
            payload: { label: "reader" },
            attempts: 2,
            maxAttempts: 5,
            timeoutMs: 30_000,
            backoff: { kind: "exponential", fromMs: 1_000, upToMs: 60_000 },
            onLeaseLost: LeaseLost.Fail,
            runOnce: false,
            availableAt: Instant.fromEpochMilliseconds(AVAILABLE_AT_MS),
            createdAt: Instant.fromEpochMilliseconds(CREATED_AT_MS),
        });
        expect(reservation.envelope.availableAt).toBeInstanceOf(Instant);
        expect(reservation.waitMs).toBe(1_500);
        expect(reservation.lastError).toBe("the first attempt failed");
        expect(reservation.previousOwner).toBe(null);
        expect(reservation.hasStarted).toBe(false);
        expect(reservation.disposition).toEqual({ action: "run" });
    });

    test("keys a row holds beyond the reader's own never reach the envelope or the reservation", () =>
    {
        const rowWithExtras = { ...validRow(), reservedUntil: "1794312060000", secret: "not for the worker" } as ReservedJobRow;
        const reservation = reservationRead(rowWithExtras);

        expect(Object.keys(reservation.envelope).sort()).toEqual([
            "attempts", "availableAt", "backoff", "createdAt", "id", "job", "kind", "maxAttempts",
            "onLeaseLost", "payload", "queue", "runOnce", "timeoutMs",
        ]);
        expect(Object.keys(reservation).sort()).toEqual(["disposition", "envelope", "hasStarted", "lastError", "lease", "previousOwner", "waitMs"]);
    });

    test("the id is carried as text without judgement, since a uuid primary key holds nothing else", () =>
    {
        expect(reservationRead(validRow({ id: 42 })).lease.jobId).toBe("42");
        expect(reservationRead(validRow({ id: 42 })).envelope.id).toBe("42");
    });

    test("the payload is passed on as it is, whatever its shape, for the job payload codec to judge when the job runs", () =>
    {
        const payloads: readonly unknown[] = [
            null,
            "a bare string",
            1e300,
            [1, [2, [3]]],
            JSON.parse("{\"__proto__\":{\"polluted\":true},\"constructor\":{\"prototype\":{}}}"),
            { nested: { values: [true, null, -0] } },
        ];

        for (const payload of payloads)
        {
            expect(reservationRead(validRow({ payload: payload })).envelope.payload as unknown).toBe(payload);
        }
    });

    test("an epoch time of negative zero digits reads as the epoch itself", () =>
    {
        expect(reservationRead(validRow({ availableAtMs: "-0" })).envelope.availableAt.equals(Instant.fromEpochMilliseconds(0))).toBe(true);
    });
});

describe("JobRowReader.read — each column judged to its domain", () =>
{
    for (const domainCase of COLUMN_DOMAINS)
    {
        describe(domainCase.column, () =>
        {
            const rowField = ROW_FIELD_OF[domainCase.column];

            for (const accepted of domainCase.accepted)
            {
                test(`accepts ${typeof accepted.stored === "string" ? `'${accepted.stored}'` : String(accepted.stored)}`, () =>
                {
                    const reservation = reservationRead(validRow({ [rowField]: accepted.stored }));

                    expect(accepted.read(reservation)).toEqual(accepted.expected);
                });
            }

            for (const refused of domainCase.refused)
            {
                test(`refuses ${refused.label}, naming ${domainCase.column} alone`, () =>
                {
                    expect(problemOf(validRow({ [rowField]: refused.stored }))).toBe(problemNaming([domainCase.column]));
                });
            }
        });
    }
});

describe("JobRowReader.read — a refused row", () =>
{
    test("answers invalid with the lease the reservation took, so the worker can fail the row through it", () =>
    {
        const result = JobRowReader.read(validRow({ kind: "cron" }), WORKER_ID);

        expect(result).toEqual({
            outcome: "invalid",
            lease: { jobId: TestJobEnvelopes.idAt(1), workerId: WORKER_ID },
            problem: problemNaming(["kind"]),
        });
    });

    test("names every column out of its domain together, in the order the reader judges them", () =>
    {
        const everyColumnRefused: ReservedJobRow = {
            id: TestJobEnvelopes.idAt(1),
            queue: "",
            kind: "cron",
            job: "",
            attempts: 0,
            maxAttempts: 0,
            timeoutMs: 0,
            backoff: null,
            onLeaseLost: "Retry",
            runOnce: "true",
            hasStarted: null,
            waitMs: "-1",
            lastError: 42,
            previousOwner: 7,
            availableAtMs: null,
            createdAtMs: null,
            payload: { label: "reader" },
        };

        expect(problemOf(everyColumnRefused)).toBe(problemNaming(JUDGED_COLUMNS));
    });

    test("names the columns and never their values, since a value is whatever a person typed into the table", () =>
    {
        const problem = problemOf(validRow({
            queue: "payroll\u200Bsecret",
            lastError: 1234567,
            waitMs: "98765432109876543210",
        }));

        expect(problem).toBe(problemNaming(["queue", "wait_ms", "last_error"]));
        expect(problem).not.toContain("payroll");
        expect(problem).not.toContain("1234567");
        expect(problem).not.toContain("98765432109876543210");
    });

    test("a failure reading the backoff that is not a refusal of it propagates as itself, rather than being taken for a bad row", () =>
    {
        const unreadable = new TypeError("the backoff could not be read");
        const backoffThatThrows = Object.defineProperty({}, "kind", {
            enumerable: true,
            get: function()
            {
                throw unreadable;
            },
        });

        expect(() => JobRowReader.read(validRow({ backoff: backoffThatThrows }), WORKER_ID)).toThrow(unreadable);
    });
});

describe("JobRowReader.read — the backoff is rebuilt through Backoff", () =>
{
    test("a stored backoff becomes a fresh plain value, the one Backoff.fromPlainData() gives, with any keys it does not know dropped", () =>
    {
        const stored = JSON.parse("{\"kind\":\"fixed\",\"everyMs\":5000,\"jitter\":true,\"__proto__\":{\"polluted\":true}}");
        const backoff = reservationRead(validRow({ backoff: stored })).envelope.backoff;

        expect(backoff).toEqual({ kind: "fixed", everyMs: 5_000 });
        expect(backoff).toEqual(Backoff.fromPlainData(stored).toPlainData());
        expect(backoff).not.toBe(stored);
        expect(Object.hasOwn(backoff, "__proto__")).toBe(false);
        expect(Object.keys(backoff)).toEqual(["kind", "everyMs"]);
    });

    test("an exponential backoff keeps both of its bounds", () =>
    {
        expect(reservationRead(validRow({ backoff: { kind: "exponential", fromMs: 30_000, upToMs: 3_600_000, extra: 1 } })).envelope.backoff)
            .toEqual({ kind: "exponential", fromMs: 30_000, upToMs: 3_600_000 });
    });
});

describe("JobRowReader — what the worker does with the job (JobDisposition)", () =>
{
    describe("a job that may run more than once", () =>
    {
        test("runs while its attempts, this one counted, are within maxAttempts", () =>
        {
            expect(JobRowReader.dispositionOf(envelopeWith({ attempts: 3, maxAttempts: 3 }), false, false)).toEqual({ action: "run" });
        });

        test("is failed unrun as attempts-used once its attempts pass maxAttempts, reclaimed or not", () =>
        {
            for (const wasReclaimed of [false, true])
            {
                expect(JobRowReader.dispositionOf(envelopeWith({ attempts: 4, maxAttempts: 3 }), wasReclaimed, false))
                    .toEqual({ action: "fail", reason: "attempts-used" });
            }
        });

        test("under LeaseLost.Fail is failed unrun as lease-lost when reclaimed, and runs when not", () =>
        {
            const failOnLoss = envelopeWith({ onLeaseLost: LeaseLost.Fail, attempts: 2, maxAttempts: 3 });

            expect(JobRowReader.dispositionOf(failOnLoss, true, false)).toEqual({ action: "fail", reason: "lease-lost" });
            // A first reservation, or one after a release, has no previous owner: no worker was lost.
            expect(JobRowReader.dispositionOf(failOnLoss, false, false)).toEqual({ action: "run" });
        });

        test("under LeaseLost.Retry runs again when reclaimed", () =>
        {
            expect(JobRowReader.dispositionOf(envelopeWith({ onLeaseLost: LeaseLost.Retry, attempts: 2 }), true, false)).toEqual({ action: "run" });
        });

        test("judges its used attempts before its LeaseLost.Fail, so a reclaim past the last attempt is attempts-used", () =>
        {
            expect(JobRowReader.dispositionOf(envelopeWith({ onLeaseLost: LeaseLost.Fail, attempts: 2, maxAttempts: 1 }), true, false))
                .toEqual({ action: "fail", reason: "attempts-used" });
        });

        test("ignores the start flag, which only a runOnce job claims", () =>
        {
            expect(JobRowReader.dispositionOf(envelopeWith({ attempts: 1 }), false, true)).toEqual({ action: "run" });
        });
    });

    describe("a runOnce job", () =>
    {
        test("that claimed its start is failed unrun as run-once-started, whatever its attempts and however its last worker ended", () =>
        {
            for (const attempts of [1, 2, JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS + 2])
            {
                for (const wasReclaimed of [false, true])
                {
                    expect(JobRowReader.dispositionOf(envelopeWith({ runOnce: true, maxAttempts: 1, attempts: attempts }), wasReclaimed, true))
                        .toEqual({ action: "fail", reason: "run-once-started" });
                }
            }
        });

        test("that never started runs through MAXIMUM_RUN_ONCE_RECLAIMS reclaims, its maxAttempts and LeaseLost.Fail aside", () =>
        {
            const lastRunnable = envelopeWith({
                runOnce: true,
                maxAttempts: 1,
                onLeaseLost: LeaseLost.Fail,
                attempts: JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS + 1,
            });

            expect(JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS).toBe(5);
            expect(JobRowReader.dispositionOf(lastRunnable, true, false)).toEqual({ action: "run" });
        });

        test("that never started is failed unrun as run-once-reclaims-used at one reclaim more", () =>
        {
            const pastTheLimit = envelopeWith({ runOnce: true, maxAttempts: 1, attempts: JobRowReader.MAXIMUM_RUN_ONCE_RECLAIMS + 2 });

            expect(JobRowReader.dispositionOf(pastTheLimit, true, false)).toEqual({ action: "fail", reason: "run-once-reclaims-used" });
        });
    });

    describe("through read(), from the row a reservation hands back", () =>
    {
        test("a row naming a previous owner was reclaimed, even one whose owner is an empty text", () =>
        {
            for (const previousOwner of ["lost-worker", ""])
            {
                expect(reservationRead(validRow({ onLeaseLost: LeaseLost.Fail, attempts: 2, previousOwner: previousOwner })).disposition)
                    .toEqual({ action: "fail", reason: "lease-lost" });
            }
        });

        test("a row naming no previous owner was not reclaimed", () =>
        {
            expect(reservationRead(validRow({ onLeaseLost: LeaseLost.Fail, attempts: 2, previousOwner: null })).disposition).toEqual({ action: "run" });
        });

        test("the start flag a runOnce row carries decides it", () =>
        {
            expect(reservationRead(validRow({ runOnce: true, maxAttempts: 1, hasStarted: true })).disposition)
                .toEqual({ action: "fail", reason: "run-once-started" });
            expect(reservationRead(validRow({ runOnce: true, maxAttempts: 1, hasStarted: false, attempts: 3 })).disposition)
                .toEqual({ action: "run" });
        });

        test("attempts one past maxAttempts, as a crash on the last attempt leaves them, are attempts-used", () =>
        {
            expect(reservationRead(validRow({ attempts: MAXIMUM_COUNTED_ATTEMPTS, maxAttempts: QueueValueDomain.MAXIMUM_ATTEMPTS })).disposition)
                .toEqual({ action: "fail", reason: "attempts-used" });
        });
    });
});
