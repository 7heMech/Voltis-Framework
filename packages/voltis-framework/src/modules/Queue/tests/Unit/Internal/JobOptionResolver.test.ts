import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import type { BackoffPlainData } from "#voltis/modules/Job/Types/BackoffPlainData";
import type { QueuedWorkKind } from "#voltis/modules/Job/Types/QueuedWorkKind";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";
import { QueueOptionInvalidError } from "#voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { JobOptionResolver } from "#voltis/modules/Queue/Internal/JobOptionResolver";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import type { DeclaredQueueOptions } from "#voltis/modules/Queue/Types/DeclaredQueueOptions";
import type { QueueOptions } from "#voltis/modules/Queue/Types/QueueOptions";
import type { ResolvedJobOptions } from "#voltis/modules/Queue/Types/ResolvedJobOptions";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `JobOptionResolver` merges a job's options — the call, then its class,
 * then `config/queue.ts` — judges each value to its domain wherever it
 * came from, and hands back options with nothing left absent. A queued
 * listener's options merge the same way from its class and config. On
 * top of the merge: `runOnce` belongs to the class and forces one
 * attempt and `LeaseLost.Fail`; a framework job always goes on the
 * framework's queue; and every wait must end by the latest time the
 * queue can store, judged from the framework clock's now.
 */

const JOB_NAME = "SendReceiptJob";
const LISTENER_NAME = "SendWelcomeEmail";

/** The frozen now every case judges waits from, unless it moves the clock. */
const NOW = Instant.fromIso("2026-11-11T09:00:00Z");

const LATEST_MS = QueueValueDomain.MAXIMUM_EPOCH_MS;

/** How long a wait can be, from {@link NOW}, and still end by the latest storable time. */
const REMAINING_MS = LATEST_MS - NOW.toEpochMilliseconds();

const ONE_HOUR_MS = 60 * 60 * 1000;

/** Every setting the resolver reads set away from its framework default, so a value read from config is told apart. */
const CONFIGURED_QUEUE: QueueConfigShape = {
    default: "database",
    connections: {
        sync: { driver: "sync" },
        database: { driver: "database", connection: "primary" },
    },
    defaultQueue: "reports",
    jobs: {
        maxAttempts: 7,
        timeout: Duration.ofSeconds(90),
        backoff: Backoff.fixed(Duration.ofSeconds(10)),
        onLeaseLost: LeaseLost.Fail,
    },
};

/** What a job declaring nothing, queued with no options, resolves to under {@link CONFIGURED_QUEUE}. */
const RESOLVED_FROM_CONFIG: ResolvedJobOptions = {
    connection: "database",
    queue: "reports",
    delayMs: 0,
    maxAttempts: 7,
    timeoutMs: 90_000,
    backoff: { kind: "fixed", everyMs: 10_000 },
    onLeaseLost: LeaseLost.Fail,
    runOnce: false,
};

/**
 * A Duration as another bundle copy's class looks here: the two methods
 * the resolver and the domain read, on no class this copy shares.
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

/**
 * A Backoff as another bundle copy builds it: the shared brand and the two
 * methods the resolver calls, on no class this copy shares.
 */
function foreignFixedBackoff(everyMs: number): Backoff
{
    const lookAlike = {
        [Symbol.for("voltis.framework.JobProtocol.backoff")]: true,
        delayForAttempt: function(): Duration
        {
            return Duration.ofMilliseconds(everyMs);
        },
        toPlainData: function(): BackoffPlainData
        {
            return { kind: "fixed", everyMs: everyMs };
        },
    };

    return lookAlike as unknown as Backoff;
}

function resolverOver(queueConfig: QueueConfigShape = CONFIGURED_QUEUE): JobOptionResolver
{
    return new JobOptionResolver(QueueSettings.fromConfig(queueConfig, false, null));
}

function resolveJob(declaredOptions: DeclaredQueueOptions, callOptions?: QueueOptions): ResolvedJobOptions
{
    return resolverOver().resolve(declaredOptions, JOB_NAME, "job", callOptions);
}

function refusalOf(work: () => unknown): QueueOptionInvalidError
{
    const refusal = FailureCapture.thrown(work, QueueOptionInvalidError);

    expect(refusal.code).toBe("queue-option-invalid");

    return refusal;
}

/** The message a job's refused option carries. */
function jobRefusalMessage(option: string, problem: string): string
{
    return `Job '${JOB_NAME}' cannot be queued: its '${option}' option ${problem}`;
}

function expectJobRefusal(refusal: QueueOptionInvalidError, option: string, problem: string): void
{
    expect(refusal.message).toBe(jobRefusalMessage(option, problem));
    expect(refusal.className).toBe(JOB_NAME);
    expect(refusal.kind).toBe("job");
    expect(refusal.option).toBe(option);
}

const BACKOFF_PAST_STORABLE_TIME = JobOptionResolver.BACKOFF_PAST_STORABLE_TIME;

/**
 * One row per option: a value at each layer, each different from the
 * layer below it, and how to read the option off the result.
 */
type PrecedenceRow = {
    readonly option: keyof QueueOptions;
    readonly fromClass: unknown;
    readonly fromCall: unknown;
    readonly read: (resolved: ResolvedJobOptions) => unknown;
    readonly expectedFromConfig: unknown;
    readonly expectedFromClass: unknown;
    readonly expectedFromCall: unknown;
};

const PRECEDENCE_ROWS: readonly PrecedenceRow[] = [
    {
        option: "queue",
        fromClass: "documents",
        fromCall: "urgent",
        read: (resolved) => resolved.queue,
        expectedFromConfig: "reports",
        expectedFromClass: "documents",
        expectedFromCall: "urgent",
    },
    {
        option: "connection",
        fromClass: "sync",
        fromCall: "audit",
        read: (resolved) => resolved.connection,
        expectedFromConfig: "database",
        expectedFromClass: "sync",
        expectedFromCall: "audit",
    },
    {
        option: "delay",
        fromClass: Duration.ofSeconds(5),
        fromCall: Duration.ofSeconds(20),
        read: (resolved) => resolved.delayMs,
        expectedFromConfig: 0,
        expectedFromClass: 5_000,
        expectedFromCall: 20_000,
    },
    {
        option: "timeout",
        fromClass: Duration.ofMinutes(2),
        fromCall: Duration.ofSeconds(30),
        read: (resolved) => resolved.timeoutMs,
        expectedFromConfig: 90_000,
        expectedFromClass: 120_000,
        expectedFromCall: 30_000,
    },
    {
        option: "backoff",
        fromClass: Backoff.fixed(Duration.ofMinutes(1)),
        fromCall: Backoff.exponential({ from: Duration.ofSeconds(2), upTo: Duration.ofMinutes(3) }),
        read: (resolved) => resolved.backoff,
        expectedFromConfig: { kind: "fixed", everyMs: 10_000 },
        expectedFromClass: { kind: "fixed", everyMs: 60_000 },
        expectedFromCall: { kind: "exponential", fromMs: 2_000, upToMs: 180_000 },
    },
    {
        option: "maxAttempts",
        fromClass: 4,
        fromCall: 9,
        read: (resolved) => resolved.maxAttempts,
        expectedFromConfig: 7,
        expectedFromClass: 4,
        expectedFromCall: 9,
    },
    {
        option: "onLeaseLost",
        fromClass: LeaseLost.Retry,
        fromCall: LeaseLost.Fail,
        read: (resolved) => resolved.onLeaseLost,
        expectedFromConfig: LeaseLost.Fail,
        expectedFromClass: LeaseLost.Retry,
        expectedFromCall: LeaseLost.Fail,
    },
];

const precedenceRows = PRECEDENCE_ROWS.map((row) => [row.option, row] as const);

/** Values outside an option's domain, with the requirement the refusal states. */
const OUT_OF_DOMAIN: readonly (readonly [string, keyof QueueOptions, unknown, string])[] = [
    ["a queue name with a space", "queue", "two words", QueueValueDomain.APP_QUEUE_NAME.requirement],
    ["a queue name with a comma", "queue", "a,b", QueueValueDomain.APP_QUEUE_NAME.requirement],
    ["a delay of a month", "delay", Duration.ofMonths(1), QueueValueDomain.FIXED_DURATION.requirement],
    ["a negative delay", "delay", Duration.ofSeconds(-1), QueueValueDomain.FIXED_DURATION.requirement],
    ["a delay that is a number, not a Duration", "delay", 5_000, QueueValueDomain.FIXED_DURATION.requirement],
    ["a delay of null, which is not no delay", "delay", null, QueueValueDomain.FIXED_DURATION.requirement],
    ["a timeout of zero", "timeout", Duration.ZERO, QueueValueDomain.TIMEOUT.requirement],
    ["a timeout past what a timer can arm", "timeout", Duration.ofDays(25), QueueValueDomain.TIMEOUT.requirement],
    ["a timeout of a year", "timeout", Duration.ofYears(1), QueueValueDomain.TIMEOUT.requirement],
    ["a backoff's plain data", "backoff", { kind: "fixed", everyMs: 1_000 }, QueueValueDomain.BACKOFF.requirement],
    ["a backoff of null", "backoff", null, QueueValueDomain.BACKOFF.requirement],
    ["no attempts", "maxAttempts", 0, QueueValueDomain.MAX_ATTEMPTS.requirement],
    ["one attempt past the ceiling", "maxAttempts", 2_147_483_647, QueueValueDomain.MAX_ATTEMPTS.requirement],
    ["a fraction of an attempt", "maxAttempts", 2.5, QueueValueDomain.MAX_ATTEMPTS.requirement],
    ["NaN attempts", "maxAttempts", Number.NaN, QueueValueDomain.MAX_ATTEMPTS.requirement],
    ["null attempts", "maxAttempts", null, QueueValueDomain.MAX_ATTEMPTS.requirement],
    ["an onLeaseLost that is not a LeaseLost value", "onLeaseLost", "Retry", QueueValueDomain.ON_LEASE_LOST.requirement],
];

/** A value in its domain for each option the table refuses, for a call overriding the class's. */
const IN_DOMAIN: Readonly<Record<keyof QueueOptions, unknown>> = {
    queue: "reports",
    connection: "database",
    delay: Duration.ofSeconds(5),
    timeout: Duration.ofSeconds(30),
    backoff: Backoff.fixed(Duration.ofSeconds(10)),
    maxAttempts: 3,
    onLeaseLost: LeaseLost.Fail,
};

beforeEach(() =>
{
    Clock.bind(new FrozenClock(NOW));
});

afterEach(() =>
{
    Clock.bind(new SystemClock());
});

describe("the order — the call, then the class, then config/queue.ts", () =>
{
    test("a job declaring nothing, queued with no options, takes every value from config, and the result is fully concrete", () =>
    {
        const resolved = resolveJob({});

        expect(resolved).toEqual(RESOLVED_FROM_CONFIG);
        expect((Object.values(resolved) as readonly unknown[]).includes(undefined)).toBe(false);
    });

    test.each(precedenceRows)("%s: config when nothing declares it, the class over config, and the call over the class", (_, row) =>
    {
        const fromClass = { [row.option]: row.fromClass } as DeclaredQueueOptions;
        const fromCall = { [row.option]: row.fromCall } as QueueOptions;

        expect(row.read(resolveJob({}))).toEqual(row.expectedFromConfig);
        expect(row.read(resolveJob(fromClass))).toEqual(row.expectedFromClass);
        expect(row.read(resolveJob({}, fromCall))).toEqual(row.expectedFromCall);
        expect(row.read(resolveJob(fromClass, fromCall))).toEqual(row.expectedFromCall);
    });

    test("each option is merged on its own: a call naming one leaves the others to the class and to config", () =>
    {
        const resolved = resolveJob({ maxAttempts: 4, timeout: Duration.ofMinutes(2) }, { queue: "urgent" });

        expect(resolved).toEqual({ ...RESOLVED_FROM_CONFIG, queue: "urgent", maxAttempts: 4, timeoutMs: 120_000 });
    });

    test("a call option given as undefined, which an application's settings allow, falls through to the class rather than clearing it", () =>
    {
        // An app's tsconfig leaves exactOptionalPropertyTypes off, so a
        // call can spell an absent option as undefined.
        const callWithAbsentOptions = { queue: undefined, maxAttempts: undefined, timeout: undefined } as unknown as QueueOptions;

        const resolved = resolveJob({ queue: "documents", maxAttempts: 4, timeout: Duration.ofMinutes(2) }, callWithAbsentOptions);

        expect([resolved.queue, resolved.maxAttempts, resolved.timeoutMs]).toEqual(["documents", 4, 120_000]);
    });

    test("with no settings in config/queue.ts, the framework's named defaults fill every value", () =>
    {
        const resolved = resolverOver({ default: "sync", connections: { sync: { driver: "sync" } } }).resolve({}, JOB_NAME, "job", undefined);

        expect(resolved).toEqual({
            connection: "sync",
            queue: QueueSettings.DEFAULT_QUEUE,
            delayMs: 0,
            maxAttempts: QueueSettings.DEFAULT_MAX_ATTEMPTS,
            timeoutMs: QueueSettings.DEFAULT_JOB_TIMEOUT_MS,
            backoff: { kind: "exponential", fromMs: 30_000, upToMs: 3_600_000 },
            onLeaseLost: QueueSettings.DEFAULT_ON_LEASE_LOST,
            runOnce: false,
        });
    });

    test("a Duration and a Backoff from another bundle copy are read by their shape and brand", () =>
    {
        const resolved = resolveJob({ backoff: foreignFixedBackoff(5_000) }, { delay: foreignDuration(2_500), timeout: foreignDuration(45_000) });

        expect(resolved.delayMs).toBe(2_500);
        expect(resolved.timeoutMs).toBe(45_000);
        expect(resolved.backoff).toEqual({ kind: "fixed", everyMs: 5_000 });
    });
});

describe("null means no limit", () =>
{
    test("a class declaring a timeout of null has none, whatever config says", () =>
    {
        expect(resolveJob({ timeout: null }).timeoutMs).toBeNull();
    });

    test("a call's timeout of null lifts the class's limit", () =>
    {
        expect(resolveJob({ timeout: Duration.ofMinutes(2) }, { timeout: null }).timeoutMs).toBeNull();
    });

    test("a call's timeout lays a limit on a class that declares none", () =>
    {
        expect(resolveJob({ timeout: null }, { timeout: Duration.ofSeconds(30) }).timeoutMs).toBe(30_000);
    });

    test("config's timeout of null means no limit for a job that declares none, which is not the same as config leaving it out", () =>
    {
        const unlimited = resolverOver({ ...CONFIGURED_QUEUE, jobs: { timeout: null } }).resolve({}, JOB_NAME, "job", undefined);
        const unstated = resolverOver({ ...CONFIGURED_QUEUE, jobs: {} }).resolve({}, JOB_NAME, "job", undefined);

        expect(unlimited.timeoutMs).toBeNull();
        expect(unstated.timeoutMs).toBe(QueueSettings.DEFAULT_JOB_TIMEOUT_MS);
    });
});

describe("every value is judged to its domain, from the call and from the class", () =>
{
    test.each(OUT_OF_DOMAIN)("%s, from the call, is refused naming the option and its requirement", (_, option, value, requirement) =>
    {
        const refusal = refusalOf(() => resolveJob({}, { [option]: value } as QueueOptions));

        expectJobRefusal(refusal, option, requirement);
    });

    test.each(OUT_OF_DOMAIN)("%s, from the class, is refused naming the option, that its class declares it, and its requirement", (_, option, value, requirement) =>
    {
        const refusal = refusalOf(() => resolveJob({ [option]: value } as DeclaredQueueOptions));

        expectJobRefusal(refusal, option, `${JobOptionResolver.DECLARED_ON_CLASS}${requirement}`);
        expect(refusal.message).toContain(`its '${option}' option (declared on its class) must`);
    });

    // Regression: only the merged value was judged, so a class declaring
    // maxAttempts = 0 queued fine through every call that passed its own.
    test.each(OUT_OF_DOMAIN)("%s, from the class, is refused even when the call passes a value of its own that is in its domain", (_, option, value, requirement) =>
    {
        const refusal = refusalOf(() => resolveJob(
            { [option]: value } as DeclaredQueueOptions,
            { [option]: IN_DOMAIN[option] } as QueueOptions
        ));

        expectJobRefusal(refusal, option, `${JobOptionResolver.DECLARED_ON_CLASS}${requirement}`);
    });

    test("when the call's value and the class's are both outside their domain, the call's is refused first, worded as the call's", () =>
    {
        const refusal = refusalOf(() => resolveJob({ maxAttempts: 0 }, { maxAttempts: -1 }));

        expectJobRefusal(refusal, "maxAttempts", QueueValueDomain.MAX_ATTEMPTS.requirement);
    });

    test("a value at the edge of its domain is accepted: the most attempts an integer column allows, the longest timer", () =>
    {
        const resolved = resolveJob({}, {
            maxAttempts: QueueValueDomain.MAXIMUM_ATTEMPTS,
            timeout: Duration.ofMilliseconds(QueueValueDomain.MAXIMUM_TIMER_WINDOW_MS),
            backoff: Backoff.fixed(Duration.ofSeconds(1)),
        });

        expect(resolved.maxAttempts).toBe(2_147_483_646);
        expect(resolved.timeoutMs).toBe(2_147_483_647);
    });

    test("a listener's refusal is worded for the listener, which cannot run on the queue", () =>
    {
        const refusal = refusalOf(() => resolverOver().resolve({ delay: Duration.ofMonths(1) }, LISTENER_NAME, "listener", undefined));

        expect(refusal.message).toBe(
            `Listener '${LISTENER_NAME}' cannot run on the queue: its 'delay' option ${JobOptionResolver.DECLARED_ON_CLASS}` +
            QueueValueDomain.FIXED_DURATION.requirement
        );
        expect(refusal.kind).toBe("listener");
    });
});

describe("the framework's own queue", () =>
{
    test("'voltis' as a call's queue is refused, naming it as the framework's own", () =>
    {
        const refusal = refusalOf(() => resolveJob({}, { queue: "voltis" }));

        expectJobRefusal(refusal, "queue", QueueValueDomain.APP_QUEUE_NAME.requirement);
        expect(refusal.message).toContain("not 'voltis', the queue the framework keeps for its own jobs.");
    });

    test("'voltis' as a job class's queue static is refused the same way", () =>
    {
        const refusal = refusalOf(() => resolveJob({ queue: "voltis" }));

        expectJobRefusal(refusal, "queue", `${JobOptionResolver.DECLARED_ON_CLASS}${QueueValueDomain.APP_QUEUE_NAME.requirement}`);
    });

    test("'voltis' as a queued listener's queue static is refused, worded for the listener", () =>
    {
        const refusal = refusalOf(() => resolverOver().resolve({ queue: "voltis" }, LISTENER_NAME, "listener", undefined));

        expect(refusal.message).toBe(
            `Listener '${LISTENER_NAME}' cannot run on the queue: its 'queue' option ${JobOptionResolver.DECLARED_ON_CLASS}` +
            QueueValueDomain.APP_QUEUE_NAME.requirement
        );
    });

    test("a framework job goes on the framework's queue, whatever the default queue is", () =>
    {
        const resolved = resolverOver().resolve({}, "PruneFinishedJobsJob", "framework", { connection: "database" });

        expect(resolved).toEqual({ ...RESOLVED_FROM_CONFIG, queue: "voltis", connection: "database" });
    });

    test.each([
        ["a call naming another queue", {}, { queue: "reports" }],
        ["a call naming the framework's queue itself", {}, { queue: "voltis" }],
        ["a class static naming a queue", { queue: "reports" }, undefined],
        ["a call naming a queue no rule accepts, judged as a framework job's first", {}, { queue: "two words" }],
    ] as const)("%s is refused for a framework job that goes on the framework's queue", (_, declaredOptions, callOptions) =>
    {
        const refusal = refusalOf(() => resolverOver().resolve(declaredOptions, "PruneFinishedJobsJob", "framework", callOptions));

        expect(refusal.message).toBe(
            "Job 'PruneFinishedJobsJob' cannot be queued: its 'queue' option cannot be set on one of the framework's " +
            "own jobs that goes on the framework's queue."
        );
        expect(refusal.kind).toBe("framework");
    });
});

describe("a framework job queued for an application's queue", () =>
{
    test("with no queue named, it goes on the default queue, as an application's job does, and never on the framework's own", () =>
    {
        const resolved = resolverOver().resolve({}, "DeliverQueuedMailJob", "framework", undefined, "application-queue");

        expect(resolved).toEqual(RESOLVED_FROM_CONFIG);
        expect(resolved.queue).not.toBe(QueueValueDomain.INTERNAL_QUEUE_NAME);
    });

    test("its queue is chosen as a job's is: the call's, then its class's, then the default", () =>
    {
        const resolver = resolverOver();
        const fromCall = resolver.resolve({ queue: "declared" }, "DeliverQueuedMailJob", "framework", { queue: "mail" }, "application-queue");
        const fromClass = resolver.resolve({ queue: "declared" }, "DeliverQueuedMailJob", "framework", {}, "application-queue");

        expect(fromCall.queue).toBe("mail");
        expect(fromClass.queue).toBe("declared");
    });

    test.each([
        ["the call", {}, { queue: "voltis" }, QueueValueDomain.APP_QUEUE_NAME.requirement],
        ["its class", { queue: "voltis" }, undefined, `${JobOptionResolver.DECLARED_ON_CLASS}${QueueValueDomain.APP_QUEUE_NAME.requirement}`],
    ] as const)("the framework's own queue named by %s is refused by the rule for an application's queue name, not as a queue set on a framework job", (_, declaredOptions, callOptions, requirement) =>
    {
        const refusal = refusalOf(
            () => resolverOver().resolve(declaredOptions, "DeliverQueuedMailJob", "framework", callOptions, "application-queue")
        );

        expect(refusal.message).toBe(`Job 'DeliverQueuedMailJob' cannot be queued: its 'queue' option ${requirement}`);
        expect(refusal.kind).toBe("framework");
        expect(refusal.option).toBe("queue");
    });

    test("every other option is merged and judged as on the framework's queue: a class's runOnce still forces one attempt and LeaseLost.Fail", () =>
    {
        const resolved = resolverOver().resolve(
            { runOnce: true },
            "DeliverQueuedMailOnceJob",
            "framework",
            { connection: "sync", delay: Duration.ofSeconds(5) },
            "application-queue"
        );

        expect(resolved).toEqual({
            ...RESOLVED_FROM_CONFIG,
            connection: "sync",
            delayMs: 5_000,
            maxAttempts: 1,
            onLeaseLost: LeaseLost.Fail,
            runOnce: true,
        });
    });

    test("the choice is read for a framework job alone: an application's job resolved with either choice goes on its own queue", () =>
    {
        const resolver = resolverOver();

        expect(resolver.resolve({}, JOB_NAME, "job", undefined, "framework-queue").queue).toBe("reports");
        expect(resolver.resolve({}, JOB_NAME, "job", undefined, "application-queue").queue).toBe("reports");
    });
});

describe("runOnce — declared on the class alone", () =>
{
    test("a class declaring runOnce gets one attempt and LeaseLost.Fail, over config's seven attempts and its default", () =>
    {
        const resolved = resolverOver({ ...CONFIGURED_QUEUE, jobs: { maxAttempts: 7, onLeaseLost: LeaseLost.Retry } })
            .resolve({ runOnce: true }, JOB_NAME, "job", undefined);

        expect(resolved.runOnce).toBe(true);
        expect(resolved.maxAttempts).toBe(1);
        expect(resolved.onLeaseLost).toBe(LeaseLost.Fail);
    });

    test("runOnce declared false, or not at all, leaves the attempts and LeaseLost to the merge", () =>
    {
        for (const declared of [{ runOnce: false }, {}, { runOnce: undefined }] as const)
        {
            const resolved = resolveJob(declared);

            expect([resolved.runOnce, resolved.maxAttempts, resolved.onLeaseLost]).toEqual([false, 7, LeaseLost.Fail]);
        }
    });

    test("a call cannot make a job run once: the option is the class's, since whether running twice is safe depends on what the job does", () =>
    {
        const callAskingToRunOnce = { runOnce: true } as unknown as QueueOptions;

        const resolved = resolveJob({}, callAskingToRunOnce);

        expect([resolved.runOnce, resolved.maxAttempts]).toEqual([false, 7]);
    });

    test("one attempt and LeaseLost.Fail declared beside runOnce agree with it, from the class or the call", () =>
    {
        expect(resolveJob({ runOnce: true, maxAttempts: 1, onLeaseLost: LeaseLost.Fail }).maxAttempts).toBe(1);
        expect(resolveJob({ runOnce: true }, { maxAttempts: 1, onLeaseLost: LeaseLost.Fail }).onLeaseLost).toBe(LeaseLost.Fail);
    });

    test.each([
        ["the class", { runOnce: true, maxAttempts: 2 }, undefined, JobOptionResolver.DECLARED_ON_CLASS],
        ["the class, though the call passes one attempt", { runOnce: true, maxAttempts: 2 }, { maxAttempts: 1 }, JobOptionResolver.DECLARED_ON_CLASS],
        ["the call", { runOnce: true }, { maxAttempts: 3 }, ""],
    ] as const)("more than one attempt from %s contradicts runOnce, and is refused naming it rather than overruled", (_, declaredOptions, callOptions, originNote) =>
    {
        const refusal = refusalOf(() => resolveJob(declaredOptions, callOptions));

        expectJobRefusal(refusal, "maxAttempts", `${originNote}contradicts runOnce, which allows one attempt. Remove one of them.`);
    });

    test.each([
        ["the class", { runOnce: true, onLeaseLost: LeaseLost.Retry }, undefined, JobOptionResolver.DECLARED_ON_CLASS],
        ["the class, though the call passes LeaseLost.Fail", { runOnce: true, onLeaseLost: LeaseLost.Retry }, { onLeaseLost: LeaseLost.Fail }, JobOptionResolver.DECLARED_ON_CLASS],
        ["the call", { runOnce: true }, { onLeaseLost: LeaseLost.Retry }, ""],
    ] as const)("LeaseLost.Retry from %s contradicts runOnce, and is refused naming it", (_, declaredOptions, callOptions, originNote) =>
    {
        const refusal = refusalOf(() => resolveJob(declaredOptions, callOptions));

        expectJobRefusal(refusal, "onLeaseLost", `${originNote}contradicts runOnce, which never runs the job again. Remove one of them.`);
    });

    test("config's attempts and LeaseLost never contradict runOnce, since a job declaring runOnce did not ask for them", () =>
    {
        const resolved = resolverOver({ ...CONFIGURED_QUEUE, jobs: { maxAttempts: 7, onLeaseLost: LeaseLost.Retry } })
            .resolve({ runOnce: true }, JOB_NAME, "job", undefined);

        expect(resolved.maxAttempts).toBe(1);
    });

    test("an attempt count outside its domain beside runOnce is refused for its domain, before any contradiction is judged", () =>
    {
        const refusal = refusalOf(() => resolveJob({ runOnce: true, maxAttempts: 0 }));

        expectJobRefusal(refusal, "maxAttempts", `${JobOptionResolver.DECLARED_ON_CLASS}${QueueValueDomain.MAX_ATTEMPTS.requirement}`);
    });

    test.each([
        ["the string 'true'", "true"],
        ["the number 1", 1],
        ["null", null],
    ])("runOnce declared as %s is refused: it must be a boolean", (_, runOnce) =>
    {
        const refusal = refusalOf(() => resolveJob({ runOnce: runOnce } as unknown as DeclaredQueueOptions));

        expectJobRefusal(refusal, "runOnce", "must be true or false.");
    });
});

describe("a queued listener's options — from its class and config alone", () =>
{
    test("a listener's statics, each read into the options one by one and so present as undefined, leave every value to config", () =>
    {
        const readStatics: DeclaredQueueOptions = {
            queue: undefined,
            connection: undefined,
            maxAttempts: undefined,
            timeout: undefined,
            backoff: undefined,
            delay: undefined,
            onLeaseLost: undefined,
            runOnce: undefined,
        };

        expect(resolverOver().resolve(readStatics, LISTENER_NAME, "listener", undefined)).toEqual(RESOLVED_FROM_CONFIG);
    });

    test("a listener's declared statics are merged over config, as a job class's are", () =>
    {
        const resolved = resolverOver().resolve(
            { queue: "notifications", delay: Duration.ofSeconds(15), maxAttempts: 2 },
            LISTENER_NAME,
            "listener",
            undefined
        );

        expect(resolved).toEqual({ ...RESOLVED_FROM_CONFIG, queue: "notifications", delayMs: 15_000, maxAttempts: 2 });
    });
});

describe("waits — bounded by the latest time the queue can store, judged from now", () =>
{
    test("a delay ending exactly at 13 September 275760 is accepted, and one ending a millisecond later is refused as 'delay'", () =>
    {
        // One attempt: a retry after a delay ending at the edge would end
        // past it, which the backoff cases below pin.
        expect(resolveJob({}, { maxAttempts: 1, delay: Duration.ofMilliseconds(REMAINING_MS) }).delayMs).toBe(REMAINING_MS);

        const refusal = refusalOf(() => resolveJob({}, { delay: Duration.ofMilliseconds(REMAINING_MS + 1) }));

        expectJobRefusal(refusal, "delay", JobOptionResolver.DELAY_PAST_STORABLE_TIME);
    });

    test("the refusal says why: the job could never run", () =>
    {
        expect(JobOptionResolver.DELAY_PAST_STORABLE_TIME).toBe(
            "is so long that it would end after 13 September 275760, the latest time the queue can store, so the job " +
            "could never run."
        );
    });

    test("a delay ending an hour before the edge is accepted", () =>
    {
        expect(resolveJob({}, { delay: Duration.ofMilliseconds(REMAINING_MS - ONE_HOUR_MS) }).delayMs).toBe(REMAINING_MS - ONE_HOUR_MS);
    });

    test("a class's delay past the edge is refused as the call's is", () =>
    {
        const refusal = refusalOf(() => resolveJob({ delay: Duration.ofMilliseconds(REMAINING_MS + 60_000) }));

        expectJobRefusal(refusal, "delay", JobOptionResolver.DELAY_PAST_STORABLE_TIME);
    });

    test("Regression: a delay as long as the whole date range was accepted, and its time then wrote itself as an empty string", () =>
    {
        const refusal = refusalOf(() => resolveJob({}, { delay: Duration.ofMilliseconds(LATEST_MS) }));

        expect(refusal.option).toBe("delay");
        expect(refusal.message).toContain("13 September 275760");
    });

    test("a delay of the largest safe number of milliseconds passes its domain and is refused for where it ends", () =>
    {
        const refusal = refusalOf(() => resolveJob({}, { delay: Duration.ofMilliseconds(Number.MAX_SAFE_INTEGER) }));

        expectJobRefusal(refusal, "delay", JobOptionResolver.DELAY_PAST_STORABLE_TIME);
    });

    test("the edge is judged from the framework clock's now, so the same delay is refused once the clock moves on", () =>
    {
        const delay = Duration.ofMilliseconds(REMAINING_MS);

        expect(resolveJob({}, { maxAttempts: 1, delay: delay }).delayMs).toBe(REMAINING_MS);

        Clock.bind(new FrozenClock(NOW.plus(Duration.ofMilliseconds(1))));

        expectJobRefusal(refusalOf(() => resolveJob({}, { maxAttempts: 1, delay: delay })), "delay", JobOptionResolver.DELAY_PAST_STORABLE_TIME);
    });

    test("a fixed backoff past the edge, with a retry to make, is refused as 'backoff', the message naming queue.jobs.backoff", () =>
    {
        const refusal = refusalOf(() => resolveJob({}, { maxAttempts: 3, backoff: Backoff.fixed(Duration.ofMilliseconds(REMAINING_MS + 60_000)) }));

        expectJobRefusal(refusal, "backoff", BACKOFF_PAST_STORABLE_TIME);
    });

    test("the backoff in config/queue.ts is judged too, which is why the refusal names it", () =>
    {
        const resolver = resolverOver({ ...CONFIGURED_QUEUE, jobs: { maxAttempts: 3, backoff: Backoff.fixed(Duration.ofMilliseconds(REMAINING_MS + 1)) } });

        const refusal = refusalOf(() => resolver.resolve({}, JOB_NAME, "job", undefined));

        expectJobRefusal(refusal, "backoff", BACKOFF_PAST_STORABLE_TIME);
    });

    test("the refusal of a backoff that could never be stored says so whatever the delay, and names queue.jobs.backoff", () =>
    {
        expect(BACKOFF_PAST_STORABLE_TIME).toBe(
            "waits so long before the job's last retry that the wait would end after 13 September 275760, the latest " +
            "time the queue can store, even with no delay. A backoff the call and the class do not declare is the one " +
            "in queue.jobs.backoff."
        );
    });

    test("a job of one attempt is never retried, so the same backoff is not judged", () =>
    {
        const backoff = Backoff.fixed(Duration.ofMilliseconds(REMAINING_MS + 60_000));

        expect(resolveJob({}, { maxAttempts: 1, backoff: backoff }).backoff).toEqual(backoff.toPlainData());
        expect(resolveJob({ runOnce: true }, { backoff: backoff }).maxAttempts).toBe(1);
    });

    test("with two attempts, a backoff ending exactly at the edge is accepted and one a millisecond longer is refused", () =>
    {
        expect(resolveJob({}, { maxAttempts: 2, backoff: Backoff.fixed(Duration.ofMilliseconds(REMAINING_MS)) }).maxAttempts).toBe(2);

        const refusal = refusalOf(() => resolveJob({}, { maxAttempts: 2, backoff: Backoff.fixed(Duration.ofMilliseconds(REMAINING_MS + 1)) }));

        expect(refusal.option).toBe("backoff");
    });

    test("the backoff is judged at its wait before the last retry, after attempt maxAttempts - 1, the longest it gives", () =>
    {
        // Doubling from a quarter of what remains: the third wait is the
        // whole remainder at most, and the fourth is past it.
        const quarterMs = Math.floor(REMAINING_MS / 4);
        const backoff = Backoff.exponential({ from: Duration.ofMilliseconds(quarterMs), upTo: Duration.ofMilliseconds(LATEST_MS) });

        expect(backoff.delayForAttempt(3).toMilliseconds()).toBeLessThanOrEqual(REMAINING_MS);
        expect(backoff.delayForAttempt(4).toMilliseconds()).toBeGreaterThan(REMAINING_MS);

        expect(resolveJob({}, { maxAttempts: 4, backoff: backoff }).maxAttempts).toBe(4);
        expect(refusalOf(() => resolveJob({}, { maxAttempts: 5, backoff: backoff })).option).toBe("backoff");
    });

    test("an exponential ceiling past the edge that the attempts never reach is accepted", () =>
    {
        const backoff = Backoff.exponential({ from: Duration.ofSeconds(1), upTo: Duration.ofMilliseconds(LATEST_MS) });

        expect(resolveJob({}, { maxAttempts: 3, backoff: backoff }).backoff).toEqual({ kind: "exponential", fromMs: 1_000, upToMs: LATEST_MS });
    });

    test("with the most attempts allowed, an exponential backoff reaches its ceiling: an hour is accepted, and a ceiling past the edge refused", () =>
    {
        const upToAnHour = Backoff.exponential({ from: Duration.ofSeconds(1), upTo: Duration.ofHours(1) });
        const upToTheEdge = Backoff.exponential({ from: Duration.ofSeconds(1), upTo: Duration.ofMilliseconds(LATEST_MS) });

        expect(resolveJob({}, { maxAttempts: QueueValueDomain.MAXIMUM_ATTEMPTS, backoff: upToAnHour }).maxAttempts).toBe(2_147_483_646);
        expect(refusalOf(() => resolveJob({}, { maxAttempts: QueueValueDomain.MAXIMUM_ATTEMPTS, backoff: upToTheEdge })).option).toBe("backoff");
    });

    test("a backoff that fits alone but not after the delay is refused as 'delay': the delay is what leaves no room for the retries", () =>
    {
        const delay = Duration.ofMilliseconds(REMAINING_MS - ONE_HOUR_MS);
        const twoHours = Backoff.fixed(Duration.ofHours(2));

        expect(resolveJob({}, { maxAttempts: 2, backoff: twoHours }).maxAttempts).toBe(2);
        expect(resolveJob({}, { maxAttempts: 2, delay: delay }).delayMs).toBe(REMAINING_MS - ONE_HOUR_MS);

        const refusal = refusalOf(() => resolveJob({}, { maxAttempts: 2, delay: delay, backoff: twoHours }));

        expectJobRefusal(refusal, "delay", JobOptionResolver.DELAY_LEAVES_NO_ROOM_FOR_RETRIES);
    });

    test("Regression: a delay ending exactly at the edge on a job that can be retried was refused as 'backoff', though only config/queue.ts named one", () =>
    {
        // Three attempts and the configured backoff, neither named by the
        // call; the delay ends in time, and leaves no room for a retry.
        const refusal = refusalOf(() => resolveJob({}, { delay: Duration.ofMilliseconds(REMAINING_MS) }));

        expectJobRefusal(refusal, "delay", JobOptionResolver.DELAY_LEAVES_NO_ROOM_FOR_RETRIES);
    });

    test("the refusal of a delay that leaves no room says how to make room", () =>
    {
        expect(JobOptionResolver.DELAY_LEAVES_NO_ROOM_FOR_RETRIES).toBe(
            "is so long that the job's retries could not be stored: counted from the end of the delay, the wait its " +
            "backoff gives before its last retry would end after 13 September 275760, the latest time the queue can " +
            "store. Shorten the delay, or give the job fewer attempts or a shorter backoff."
        );
    });

    test("a backoff past the edge on its own is refused as 'backoff' after a delay too, since no delay could make room for it", () =>
    {
        const refusal = refusalOf(() => resolveJob({}, {
            maxAttempts: 2,
            delay: Duration.ofMinutes(5),
            backoff: Backoff.fixed(Duration.ofMilliseconds(REMAINING_MS + 1)),
        }));

        expectJobRefusal(refusal, "backoff", BACKOFF_PAST_STORABLE_TIME);
    });

    test("after the delay, a backoff ending exactly at the edge is accepted and one a millisecond longer is refused as 'delay'", () =>
    {
        const delay = Duration.ofMilliseconds(REMAINING_MS - ONE_HOUR_MS);

        expect(resolveJob({}, { maxAttempts: 2, delay: delay, backoff: Backoff.fixed(Duration.ofMilliseconds(ONE_HOUR_MS)) }).maxAttempts).toBe(2);
        expect(refusalOf(() => resolveJob({}, { maxAttempts: 2, delay: delay, backoff: Backoff.fixed(Duration.ofMilliseconds(ONE_HOUR_MS + 1)) })).option)
            .toBe("delay");
    });

    test("a delay past the edge is refused as 'delay' before its backoff is judged", () =>
    {
        const refusal = refusalOf(() => resolveJob({}, {
            maxAttempts: 3,
            delay: Duration.ofMilliseconds(REMAINING_MS + 1),
            backoff: Backoff.fixed(Duration.ofMilliseconds(REMAINING_MS + 1)),
        }));

        expect(refusal.option).toBe("delay");
    });
});

describe("the kinds a refusal can name", () =>
{
    test("every kind of queued work resolves through the one path", () =>
    {
        const everyKind: Record<QueuedWorkKind, true> = { job: true, listener: true, framework: true };

        for (const kind of Object.keys(everyKind) as QueuedWorkKind[])
        {
            const resolved = resolverOver().resolve({}, JOB_NAME, kind, undefined);

            expect(resolved.queue).toBe(kind === "framework" ? "voltis" : "reports");
        }
    });
});
