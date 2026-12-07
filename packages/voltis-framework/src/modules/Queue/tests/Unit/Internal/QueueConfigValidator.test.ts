import { describe, expect, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { Backoff } from "@voltis/modules/Job/Backoff";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueConfigInvalidError } from "@voltis/modules/Queue/Errors/QueueConfigInvalidError";
import { QueueConfigValidator } from "@voltis/modules/Queue/Internal/QueueConfigValidator";
import { QueueValueDomain } from "@voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { DeadlineTimer } from "@voltis/modules/Queue/Worker/DeadlineTimer";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `QueueConfigValidator` judges the whole `queue.*` tree at boot, so a
 * mistake surfaces as a `QueueConfigInvalidError` naming the exact key
 * rather than as an opaque failure when the first job is queued. Every
 * refusal below is pinned to its key path and its sentence. Beside it,
 * the named defaults `QueueSettings` fills for every optional setting.
 * The required keys `QueueFrameworkModule.register()` checks before the
 * validator runs are the framework module's own suite's.
 */

const MAXIMUM_TIMER_WINDOW_MS = QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS;

/** The longest table name the validator allows: what the longest index name built from it leaves of Postgres's 63 bytes. */
const MAXIMUM_TABLE_NAME_LENGTH = 43;

/** Every setting written out, as the shipped config writes them. */
function fullConfig(): Record<string, unknown>
{
    return {
        default: "sync",
        connections: {
            sync: { driver: "sync" },
            database: {
                driver: "database",
                connection: "primary",
                tables: { jobs: "jobs", failed: "failed_jobs", finished: "finished_jobs", schedules: "job_schedules" },
            },
        },
        defaultQueue: "default",
        jobs: {
            maxAttempts: 3,
            timeout: Duration.ofMinutes(5),
            backoff: Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) }),
            onLeaseLost: LeaseLost.Retry,
        },
        worker: {
            lease: Duration.ofSeconds(60),
            pollInterval: Duration.ofSeconds(1),
            drainTimeout: Duration.ofSeconds(30),
            blockedThreadGrace: Duration.ofSeconds(30),
        },
        finishedJobs: {
            enabled: true,
            retention: Duration.ofDays(7),
        },
    };
}

/** {@link fullConfig} with one setting replaced, named by its path below `queue.`. */
function configWith(path: string, value: unknown): Record<string, unknown>
{
    const config = fullConfig();
    const segments = path.split(".");
    const lastSegment = segments.pop() as string;
    let block: Record<string, unknown> = config;

    for (const segment of segments)
    {
        block = block[segment] as Record<string, unknown>;
    }

    if (value === undefined)
    {
        Reflect.deleteProperty(block, lastSegment);
    }
    else
    {
        block[lastSegment] = value;
    }

    return config;
}

function validate(config: unknown): void
{
    QueueConfigValidator.validate(config as QueueConfigShape);
}

function refusalOf(config: unknown): QueueConfigInvalidError
{
    const refusal = FailureCapture.thrown(() => validate(config), QueueConfigInvalidError);

    expect(refusal.code).toBe("queue-config-invalid");

    return refusal;
}

function expectRefusal(config: unknown, configKeyPath: string, problem: string): void
{
    const refusal = refusalOf(config);

    expect(refusal.configKeyPath).toBe(configKeyPath);
    expect(refusal.message).toBe(
        `Queue config value '${configKeyPath}' is invalid: ${problem} Fix it in your app's 'config/queue.ts' and reboot.`
    );
}

/**
 * A Duration as another bundle copy's class looks here: the two methods
 * the validator reads, on no class this copy shares.
 */
function foreignDuration(lengthMs: number): Duration
{
    const lookAlike = {
        hasCalendarUnits: function(): boolean
        {
            return false;
        },
        toMilliseconds: function(): number
        {
            return lengthMs;
        },
    };

    return lookAlike as unknown as Duration;
}

function settingsFrom(queueConfig: QueueConfigShape): QueueSettings
{
    return QueueSettings.fromConfig(queueConfig, false, null);
}

const TABLE_NAME_PROBLEM =
    "must be an unquoted SQL identifier of letters, digits and underscores, starting with a letter or underscore, " +
    `of at most ${MAXIMUM_TABLE_NAME_LENGTH} characters.`;

/** Every duration setting a timer arms, with the rule it is judged by. */
const TIMER_ARMED_SETTINGS: readonly (readonly [string, string, boolean])[] = [
    ["jobs.timeout", QueueValueDomain.TIMEOUT.requirement, false],
    ["worker.lease", QueueValueDomain.TIMER_WINDOW.requirement, false],
    ["worker.pollInterval", QueueValueDomain.TIMER_WINDOW.requirement, false],
    ["worker.drainTimeout", QueueValueDomain.TIMER_WINDOW_OR_ZERO.requirement, true],
];

describe("a config the validator accepts", () =>
{
    test("every setting written out, as the shipped config writes them, passes", () =>
    {
        expect(() => validate(fullConfig())).not.toThrow();
    });

    test("the two required keys alone pass: every other setting is optional", () =>
    {
        expect(() => validate({ default: "sync", connections: { sync: { driver: "sync" } } })).not.toThrow();
    });

    test("a database connection with no tables block passes, taking the queue's own names", () =>
    {
        expect(() => validate(configWith("connections.database.tables", undefined))).not.toThrow();
    });

    test("durations and a backoff built by another bundle copy pass, judged by their shape and brand", () =>
    {
        const config = configWith("worker.lease", foreignDuration(45_000));

        (config["jobs"] as Record<string, unknown>)["backoff"] = { [Symbol.for("voltis.framework.JobProtocol.backoff")]: true };

        expect(() => validate(config)).not.toThrow();
    });
});

describe("queue.connections", () =>
{
    test.each([
        ["left out", undefined],
        ["null", null],
        ["an empty object", {}],
        ["an array of entries", [{ driver: "sync" }]],
        ["a string", "sync"],
    ])("%s is refused: at least one connection must be declared", (_, connections) =>
    {
        expectRefusal({ default: "sync", connections: connections }, "queue.connections", "must be an object declaring at least one connection.");
    });

    test.each([
        ["null", null],
        ["a string", "sync"],
        ["an array", [{ driver: "sync" }]],
    ])("an entry that is %s is refused, naming the connection", (_, entry) =>
    {
        expectRefusal(configWith("connections.sync", entry), "queue.connections.sync", "must be an object with a 'driver'.");
    });

    test.each([
        ["left out", undefined],
        ["unknown", "redis"],
        ["capitalised", "Sync"],
        ["padded", "database "],
        ["null", null],
    ])("a driver %s is refused, naming the drivers there are", (_, driver) =>
    {
        expectRefusal(configWith("connections.sync.driver", driver), "queue.connections.sync.driver", "must be 'sync' or 'database'.");
    });

    test.each([
        ["left out", undefined],
        ["empty", ""],
        ["a number", 42],
        ["null", null],
    ])("a database connection whose database connection is %s is refused", (_, connection) =>
    {
        expectRefusal(
            configWith("connections.database.connection", connection),
            "queue.connections.database.connection",
            "must name a connection from config/database.ts."
        );
    });

    test("a sync connection's other keys are not read: it needs no tables and no database", () =>
    {
        expect(() => validate(configWith("connections.sync", { driver: "sync", tables: "anything", connection: 42 }))).not.toThrow();
    });
});

describe("queue.connections.<name>.tables", () =>
{
    test.each([
        ["null", null],
        ["an array", ["jobs"]],
        ["a string", "jobs"],
    ])("a tables block that is %s is refused", (_, tables) =>
    {
        expectRefusal(configWith("connections.database.tables", tables), "queue.connections.database.tables", "must be an object of table names.");
    });

    test.each([
        ["a misspelt key", "job"],
        ["an own __proto__ key", "__proto__"],
        ["an own constructor key", "constructor"],
    ])("%s is not a table the queue keeps, and is refused naming the ones it does", (_, tableKey) =>
    {
        // A computed key makes `__proto__` an own property rather than
        // setting the prototype.
        const tables: Record<string, unknown> = { [tableKey]: "my_table" };

        expect(Object.hasOwn(tables, tableKey)).toBe(true);
        expectRefusal(
            configWith("connections.database.tables", tables),
            `queue.connections.database.tables.${tableKey}`,
            "is not a table the queue keeps: it keeps jobs, failed, finished, schedules."
        );
    });

    test.each([
        ["lowercase", "jobs"],
        ["starting with an underscore", "_jobs"],
        ["mixed case with digits", "Queue_Jobs_2"],
        ["one letter", "j"],
        ["the longest allowed", "j".repeat(MAXIMUM_TABLE_NAME_LENGTH)],
    ])("a table name %s is an identifier the queue can use", (_, tableName) =>
    {
        expect(() => validate(configWith("connections.database.tables.jobs", tableName))).not.toThrow();
    });

    test.each([
        ["empty", ""],
        ["starting with a digit", "2jobs"],
        ["with a hyphen", "my-jobs"],
        ["with a space", "my jobs"],
        ["carrying a second statement", "jobs;drop table users"],
        ["already quoted", "\"jobs\""],
        ["schema-qualified", "public.jobs"],
        ["with a letter outside ASCII", "j\u00F6bs"],
        ["with a NUL", "jobs\x00"],
        ["with a trailing line feed", "jobs\n"],
        ["one character past the limit", "j".repeat(MAXIMUM_TABLE_NAME_LENGTH + 1)],
        ["a number", 42],
        ["null", null],
    ])("a table name %s is refused, since it is written into the SQL queue:install-tables runs", (_, tableName) =>
    {
        expectRefusal(configWith("connections.database.tables.jobs", tableName), "queue.connections.database.tables.jobs", TABLE_NAME_PROBLEM);
    });

    test("the limit leaves room for the longest index suffix inside the 63 bytes Postgres keeps of an identifier", () =>
    {
        expect(MAXIMUM_TABLE_NAME_LENGTH).toBe(63 - QueueSchemaSql.LONGEST_INDEX_SUFFIX_BYTES);
    });

    test.each(["jobs", "failed", "finished", "schedules"])("the %s table's name is judged, and its refusal names that table", (tableKey) =>
    {
        expectRefusal(
            configWith(`connections.database.tables.${tableKey}`, "not-an-identifier"),
            `queue.connections.database.tables.${tableKey}`,
            TABLE_NAME_PROBLEM
        );
    });
});

/** {@link fullConfig} with a second database queue connection beside `database`. */
function configWithSecondConnection(secondConnection: Record<string, unknown>): Record<string, unknown>
{
    const config = fullConfig();

    (config["connections"] as Record<string, unknown>)["urgent"] = { driver: "database", ...secondConnection };

    return config;
}

const SHARED_TABLE_CONSEQUENCE =
    "Two queue connections over one table would each prune it, and each one's workers would take the other's jobs: " +
    "give this connection tables of its own, or remove one of the two.";

const LEFT_OUT_NOTE = " The setting is left out, so it takes the queue's own name for the table.";

describe("queue.connections — every table a database connection keeps is its own", () =>
{
    test("a second connection on the same database with no tables block is refused at its jobs table, saying it takes the queue's own name", () =>
    {
        expectRefusal(
            configWithSecondConnection({ connection: "primary" }),
            "queue.connections.urgent.tables.jobs",
            "names the table 'jobs' on database connection 'primary', which queue connection 'database' already uses " +
            `as its jobs table. ${SHARED_TABLE_CONSEQUENCE}${LEFT_OUT_NOTE}`
        );
    });

    test("a jobs table named the same as another connection's is refused without the left-out note, since the name is configured", () =>
    {
        expectRefusal(
            configWithSecondConnection({
                connection: "primary",
                tables: { jobs: "jobs", failed: "urgent_failed", finished: "urgent_finished", schedules: "urgent_schedules" },
            }),
            "queue.connections.urgent.tables.jobs",
            "names the table 'jobs' on database connection 'primary', which queue connection 'database' already uses " +
            `as its jobs table. ${SHARED_TABLE_CONSEQUENCE}`
        );
    });

    test("sharing only the schedules table is refused at that table: two connections would each claim one entry's runs", () =>
    {
        expectRefusal(
            configWithSecondConnection({
                connection: "primary",
                tables: { jobs: "urgent_jobs", failed: "urgent_failed", finished: "urgent_finished", schedules: "job_schedules" },
            }),
            "queue.connections.urgent.tables.schedules",
            "names the table 'job_schedules' on database connection 'primary', which queue connection 'database' " +
            `already uses as its schedules table. ${SHARED_TABLE_CONSEQUENCE}`
        );
    });

    test("one connection's failed table named as another's jobs table is refused, naming the part it plays for the other", () =>
    {
        expectRefusal(
            configWithSecondConnection({
                connection: "primary",
                tables: { jobs: "urgent_jobs", failed: "jobs", finished: "urgent_finished", schedules: "urgent_schedules" },
            }),
            "queue.connections.urgent.tables.failed",
            "names the table 'jobs' on database connection 'primary', which queue connection 'database' already uses " +
            `as its jobs table. ${SHARED_TABLE_CONSEQUENCE}`
        );
    });

    test("the same table names on another database connection pass: they are other tables", () =>
    {
        expect(() => validate(configWithSecondConnection({ connection: "analytics" }))).not.toThrow();
    });

    test("tables of its own on the same database connection pass", () =>
    {
        expect(() => validate(configWithSecondConnection({
            connection: "primary",
            tables: { jobs: "urgent_jobs", failed: "urgent_failed", finished: "urgent_finished", schedules: "urgent_schedules" },
        }))).not.toThrow();
    });

    test("names that differ only in case pass, since the queue quotes every table name and Postgres keeps quoted names as written", () =>
    {
        expect(() => validate(configWithSecondConnection({
            connection: "primary",
            tables: { jobs: "Jobs", failed: "Failed_Jobs", finished: "Finished_Jobs", schedules: "Job_Schedules" },
        }))).not.toThrow();
        expect(QueueSchemaSql.quoteIdentifier("Jobs")).toBe("\"Jobs\"");
    });

    test("within one connection, a failed table named as its own jobs table is refused at the failed table", () =>
    {
        expectRefusal(
            configWith("connections.database.tables.failed", "jobs"),
            "queue.connections.database.tables.failed",
            "names the table 'jobs', which is already its jobs table: each of the queue's tables needs a table of its own."
        );
    });

    test("within one connection, a configured name that is the queue's own name for another of its tables left out is refused", () =>
    {
        const config = configWith("connections.database.tables", { finished: "failed_jobs" });

        expectRefusal(
            config,
            "queue.connections.database.tables.finished",
            "names the table 'failed_jobs', which is already its failed table: each of the queue's tables needs a table " +
            "of its own."
        );
    });

    test("a left-out name that is another of the connection's configured names is refused with the left-out note", () =>
    {
        expectRefusal(
            configWith("connections.database.tables", { jobs: "failed_jobs" }),
            "queue.connections.database.tables.failed",
            "names the table 'failed_jobs', which is already its jobs table: each of the queue's tables needs a table " +
            `of its own.${LEFT_OUT_NOTE}`
        );
    });

    test("two sync connections pass: a sync connection keeps no tables", () =>
    {
        const config = fullConfig();

        (config["connections"] as Record<string, unknown>)["inline"] = { driver: "sync" };

        expect(() => validate(config)).not.toThrow();
    });
});

describe("queue.default", () =>
{
    test.each([
        ["left out", undefined],
        ["a number", 42],
        ["null", null],
        ["a connection not configured", "redis"],
        ["a configured name in another case", "Sync"],
        ["a configured name with a trailing space", "sync "],
        ["constructor, which every object inherits but no config declares", "constructor"],
        ["toString, inherited the same way", "toString"],
        ["__proto__", "__proto__"],
    ])("%s is refused, listing the configured connections", (_, defaultConnection) =>
    {
        expectRefusal(
            configWith("default", defaultConnection),
            "queue.default",
            "must name a configured connection. Configured connections: sync, database."
        );
    });

    test("the connections are judged before the default, so a broken entry is named rather than the default that names it", () =>
    {
        const config = configWith("connections.database.driver", "redis");

        config["default"] = "database";

        expect(refusalOf(config).configKeyPath).toBe("queue.connections.database.driver");
    });
});

describe("queue.defaultQueue", () =>
{
    test("'voltis', the framework's own queue, is refused as the default queue", () =>
    {
        expectRefusal(configWith("defaultQueue", "voltis"), "queue.defaultQueue", QueueValueDomain.APP_QUEUE_NAME.requirement);
    });

    test.each([
        ["empty", ""],
        ["two names", "a,b"],
        ["with a space", "a b"],
        ["with a lone surrogate", "a\uD800"],
        ["null", null],
        ["a number", 1],
    ])("a default queue %s is refused", (_, defaultQueue) =>
    {
        expectRefusal(configWith("defaultQueue", defaultQueue), "queue.defaultQueue", QueueValueDomain.APP_QUEUE_NAME.requirement);
    });

    test("left out, it is not judged, and the named default stands in", () =>
    {
        expect(() => validate(configWith("defaultQueue", undefined))).not.toThrow();
    });
});

describe("the optional blocks — queue.jobs, queue.worker and queue.finishedJobs", () =>
{
    test.each(["jobs", "worker", "finishedJobs"])("queue.%s, when present, must be an object", (block) =>
    {
        for (const notABlock of [null, [], "settings", 1])
        {
            expectRefusal(configWith(block, notABlock), `queue.${block}`, "must be an object.");
        }
    });

    test.each(["jobs", "worker", "finishedJobs"])("queue.%s may be left out", (block) =>
    {
        expect(() => validate(configWith(block, undefined))).not.toThrow();
    });

    test.each([
        ["no attempts", 0],
        ["one past the ceiling", 2_147_483_647],
        ["a fraction", 2.5],
        ["a string", "3"],
        ["null", null],
    ])("queue.jobs.maxAttempts of %s is refused", (_, maxAttempts) =>
    {
        expectRefusal(configWith("jobs.maxAttempts", maxAttempts), "queue.jobs.maxAttempts", QueueValueDomain.MAX_ATTEMPTS.requirement);
    });

    test("queue.jobs.maxAttempts at the ceiling passes", () =>
    {
        expect(() => validate(configWith("jobs.maxAttempts", QueueValueDomain.MAXIMUM_ATTEMPTS))).not.toThrow();
    });

    test("queue.jobs.timeout of null, no limit, passes", () =>
    {
        expect(() => validate(configWith("jobs.timeout", null))).not.toThrow();
    });

    test("queue.jobs.backoff that is not a Backoff is refused", () =>
    {
        expectRefusal(configWith("jobs.backoff", { kind: "fixed", everyMs: 1_000 }), "queue.jobs.backoff", QueueValueDomain.BACKOFF.requirement);
        expectRefusal(configWith("jobs.backoff", Duration.ofSeconds(5)), "queue.jobs.backoff", QueueValueDomain.BACKOFF.requirement);
    });

    test("queue.jobs.onLeaseLost that is not a LeaseLost value is refused", () =>
    {
        expectRefusal(configWith("jobs.onLeaseLost", "Retry"), "queue.jobs.onLeaseLost", QueueValueDomain.ON_LEASE_LOST.requirement);
    });

    test.each([
        ["a string", "yes"],
        ["a number", 1],
        ["null", null],
    ])("queue.finishedJobs.enabled of %s is refused: it must be a boolean", (_, enabled) =>
    {
        expectRefusal(configWith("finishedJobs.enabled", enabled), "queue.finishedJobs.enabled", "must be true or false.");
    });

    test("queue.finishedJobs.enabled false passes", () =>
    {
        expect(() => validate(configWith("finishedJobs.enabled", false))).not.toThrow();
    });

    test("queue.finishedJobs.retention must have a fixed length and not be negative", () =>
    {
        for (const retention of [Duration.ofMonths(1), Duration.ofSeconds(-1), null, 7])
        {
            expectRefusal(configWith("finishedJobs.retention", retention), "queue.finishedJobs.retention", QueueValueDomain.FIXED_DURATION.requirement);
        }
    });

    test("queue.finishedJobs.retention is a cutoff, not a timer, so it may run past the timer ceiling", () =>
    {
        expect(() => validate(configWith("finishedJobs.retention", Duration.ofDays(3_650)))).not.toThrow();
        expect(() => validate(configWith("finishedJobs.retention", Duration.ofMilliseconds(MAXIMUM_TIMER_WINDOW_MS + 1)))).not.toThrow();
    });
});

describe("queue.worker.blockedThreadGrace", () =>
{
    test("two seconds, the shortest grace, passes, and a millisecond less is refused", () =>
    {
        expect(() => validate(configWith("worker.blockedThreadGrace", Duration.ofSeconds(2)))).not.toThrow();
        expectRefusal(
            configWith("worker.blockedThreadGrace", Duration.ofMilliseconds(1_999)),
            "queue.worker.blockedThreadGrace",
            QueueValueDomain.BLOCKED_THREAD_GRACE.requirement
        );
    });

    test("the shortest grace is two of the pings a lease thread sends a stopping worker's main thread, so a main thread that is answering is never taken to be blocked", () =>
    {
        expect(QueueValueDomain.MINIMUM_BLOCKED_THREAD_GRACE_MS).toBe(2 * LeaseThread.EXIT_WATCH_PING_INTERVAL_MS);
    });

    test.each([
        ["zero", Duration.ZERO],
        ["negative", Duration.ofSeconds(-30)],
        ["a month, which has no fixed length", Duration.ofMonths(1)],
        ["null", null],
        ["a bare number of milliseconds", 30_000],
    ])("a grace that is %s is refused", (_, grace) =>
    {
        expectRefusal(configWith("worker.blockedThreadGrace", grace), "queue.worker.blockedThreadGrace", QueueValueDomain.BLOCKED_THREAD_GRACE.requirement);
    });

    test("a grace longer than one timer can arm passes, since the thread arms its kill in steps", () =>
    {
        expect(() => validate(configWith("worker.blockedThreadGrace", Duration.ofMilliseconds(MAXIMUM_TIMER_WINDOW_MS + 1)))).not.toThrow();
    });

    test("the longest grace passes, and a millisecond more is refused, since the thread could not arm it beside the longest deadline", () =>
    {
        const longestGraceMs = QueueValueDomain.MAXIMUM_BLOCKED_THREAD_GRACE_MS;

        expect(() => validate(configWith("worker.blockedThreadGrace", Duration.ofMilliseconds(longestGraceMs)))).not.toThrow();
        expectRefusal(
            configWith("worker.blockedThreadGrace", Duration.ofMilliseconds(longestGraceMs + 1)),
            "queue.worker.blockedThreadGrace",
            QueueValueDomain.BLOCKED_THREAD_GRACE.requirement
        );
    });

    test("the longest grace beside the longest deadline is a delay the thread's timer arms, so no grace the config accepts stops the thread", () =>
    {
        const longestDeadlineMs = QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS + QueueValueDomain.MAXIMUM_BLOCKED_THREAD_GRACE_MS;
        const timer = DeadlineTimer.start(longestDeadlineMs, () => {});

        timer.cancel();

        expect(() => DeadlineTimer.start(longestDeadlineMs + 1, () => {})).toThrow(RangeError);
    });

    test("a grace from another bundle copy passes, judged by its shape", () =>
    {
        expect(() => validate(configWith("worker.blockedThreadGrace", foreignDuration(5_000)))).not.toThrow();
    });
});

describe("every timer-armed duration — calendar-free and within the ceiling", () =>
{
    test.each(TIMER_ARMED_SETTINGS)("queue.%s at the ceiling passes, and a millisecond past it is refused", (path, requirement) =>
    {
        expect(() => validate(configWith(path, Duration.ofMilliseconds(MAXIMUM_TIMER_WINDOW_MS)))).not.toThrow();
        expectRefusal(configWith(path, Duration.ofMilliseconds(MAXIMUM_TIMER_WINDOW_MS + 1)), `queue.${path}`, requirement);
    });

    test.each(TIMER_ARMED_SETTINGS)("queue.%s of a month or a year is refused, having no fixed length", (path, requirement) =>
    {
        expectRefusal(configWith(path, Duration.ofMonths(1)), `queue.${path}`, requirement);
        expectRefusal(configWith(path, Duration.ofYears(1)), `queue.${path}`, requirement);
    });

    test.each(TIMER_ARMED_SETTINGS)("queue.%s that is negative is refused", (path, requirement) =>
    {
        expectRefusal(configWith(path, Duration.ofSeconds(-1)), `queue.${path}`, requirement);
    });

    test.each(TIMER_ARMED_SETTINGS)("queue.%s of zero is refused, except the drain, which may not wait", (path, requirement, allowsZero) =>
    {
        if (allowsZero)
        {
            expect(() => validate(configWith(path, Duration.ZERO))).not.toThrow();
        }
        else
        {
            expectRefusal(configWith(path, Duration.ZERO), `queue.${path}`, requirement);
        }
    });

    test.each(["worker.lease", "worker.pollInterval", "worker.drainTimeout"])("queue.%s of null is refused: only a job's timeout means no limit by null", (path) =>
    {
        expect(refusalOf(configWith(path, null)).configKeyPath).toBe(`queue.${path}`);
    });
});

describe("QueueSettings — the named defaults for every optional setting", () =>
{
    test("the defaults are the values the shipped config writes out", () =>
    {
        expect(QueueSettings.DEFAULT_QUEUE).toBe("default");
        expect(QueueSettings.DEFAULT_MAX_ATTEMPTS).toBe(3);
        expect(QueueSettings.DEFAULT_JOB_TIMEOUT_MS).toBe(5 * 60 * 1000);
        expect(QueueSettings.DEFAULT_ON_LEASE_LOST).toBe(LeaseLost.Retry);
        expect(QueueSettings.DEFAULT_LEASE_MS).toBe(60 * 1000);
        expect(QueueSettings.DEFAULT_POLL_INTERVAL_MS).toBe(1000);
        expect(QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS).toBe(30 * 1000);
        expect(QueueSettings.DEFAULT_BLOCKED_THREAD_GRACE_MS).toBe(30 * 1000);
        expect(QueueSettings.DEFAULT_FINISHED_JOB_RETENTION_MS).toBe(7 * 24 * 60 * 60 * 1000);
    });

    test("a config with only the required keys takes every default", () =>
    {
        const settings = settingsFrom({ default: "sync", connections: { sync: { driver: "sync" } } });

        expect(settings.defaultConnection).toBe("sync");
        expect(settings.defaultQueue).toBe(QueueSettings.DEFAULT_QUEUE);
        expect(settings.defaultMaxAttempts).toBe(QueueSettings.DEFAULT_MAX_ATTEMPTS);
        expect(settings.defaultTimeoutMs).toBe(QueueSettings.DEFAULT_JOB_TIMEOUT_MS);
        expect(settings.defaultBackoff.toPlainData()).toEqual({ kind: "exponential", fromMs: 30_000, upToMs: 3_600_000 });
        expect(settings.defaultOnLeaseLost).toBe(QueueSettings.DEFAULT_ON_LEASE_LOST);
        expect(settings.leaseMs).toBe(QueueSettings.DEFAULT_LEASE_MS);
        expect(settings.pollIntervalMs).toBe(QueueSettings.DEFAULT_POLL_INTERVAL_MS);
        expect(settings.drainTimeoutMs).toBe(QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS);
        expect(settings.blockedThreadGraceMs).toBe(QueueSettings.DEFAULT_BLOCKED_THREAD_GRACE_MS);
        expect(settings.keepsFinishedJobs).toBe(true);
        expect(settings.finishedJobRetentionMs).toBe(QueueSettings.DEFAULT_FINISHED_JOB_RETENTION_MS);
    });

    test("each block present but empty takes the same defaults as each block left out", () =>
    {
        const leftOut = settingsFrom({ default: "sync", connections: { sync: { driver: "sync" } } });
        const empty = settingsFrom({ default: "sync", connections: { sync: { driver: "sync" } }, jobs: {}, worker: {}, finishedJobs: {} });

        expect(empty).toEqual(leftOut);
    });

    test("every configured setting is read in milliseconds over its default", () =>
    {
        const settings = settingsFrom({
            default: "database",
            connections: { sync: { driver: "sync" }, database: { driver: "database", connection: "primary" } },
            defaultQueue: "reports",
            jobs: {
                maxAttempts: 9,
                timeout: Duration.ofSeconds(45),
                backoff: Backoff.fixed(Duration.ofSeconds(4)),
                onLeaseLost: LeaseLost.Fail,
            },
            worker: {
                lease: Duration.ofSeconds(20),
                pollInterval: Duration.ofMilliseconds(250),
                drainTimeout: Duration.ZERO,
                blockedThreadGrace: Duration.ofSeconds(5),
            },
            finishedJobs: { enabled: false, retention: Duration.ofHours(12) },
        });

        expect([
            settings.defaultConnection,
            settings.defaultQueue,
            settings.defaultMaxAttempts,
            settings.defaultTimeoutMs,
            settings.defaultBackoff.toPlainData(),
            settings.defaultOnLeaseLost,
            settings.leaseMs,
            settings.pollIntervalMs,
            settings.drainTimeoutMs,
            settings.blockedThreadGraceMs,
            settings.keepsFinishedJobs,
            settings.finishedJobRetentionMs,
        ]).toEqual(["database", "reports", 9, 45_000, { kind: "fixed", everyMs: 4_000 }, LeaseLost.Fail, 20_000, 250, 0, 5_000, false, 43_200_000]);
    });

    test("a job timeout of null is no limit, which a timeout left out is not", () =>
    {
        expect(settingsFrom({ default: "sync", connections: { sync: { driver: "sync" } }, jobs: { timeout: null } }).defaultTimeoutMs).toBeNull();
        expect(settingsFrom({ default: "sync", connections: { sync: { driver: "sync" } }, jobs: {} }).defaultTimeoutMs)
            .toBe(QueueSettings.DEFAULT_JOB_TIMEOUT_MS);
    });

    test("a drain of zero stays zero rather than taking the default", () =>
    {
        expect(settingsFrom({ default: "sync", connections: { sync: { driver: "sync" } }, worker: { drainTimeout: Duration.ZERO } }).drainTimeoutMs)
            .toBe(0);
    });

    test("whether the app runs in production and its time zone are carried as given", () =>
    {
        const production = QueueSettings.fromConfig({ default: "sync", connections: { sync: { driver: "sync" } } }, true, "Europe/London");
        const development = QueueSettings.fromConfig({ default: "sync", connections: { sync: { driver: "sync" } } }, false, null);

        expect([production.isProductionEnvironment, production.appTimeZone]).toEqual([true, "Europe/London"]);
        expect([development.isProductionEnvironment, development.appTimeZone]).toEqual([false, null]);
    });

    test("the connections are kept as configured, for the manager to look its drivers up in", () =>
    {
        const config = fullConfig() as unknown as QueueConfigShape;

        expect(settingsFrom(config).connections).toBe(config.connections);
    });
});
