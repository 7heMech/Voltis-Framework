import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Weekday } from "@voltis/modules/DateTime/Types/Weekday";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { QueueOptionInvalidError } from "@voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { ScheduleDefinitionError } from "@voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { UnknownQueueConnectionError } from "@voltis/modules/Queue/Errors/UnknownQueueConnectionError";
import { PruneFinishedJobsJob } from "@voltis/modules/Queue/FrameworkJobs/PruneFinishedJobsJob";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import type { Schedule } from "@voltis/modules/Queue/Scheduling/Schedule";
import { ScheduleRegistrationWindow } from "@voltis/modules/Queue/Scheduling/ScheduleRegistrationWindow";
import type { ScheduleDefinitionReason } from "@voltis/modules/Queue/Scheduling/Types/ScheduleDefinitionReason";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";
import { ModuleRegistrar } from "@voltis/modules/System/ModuleRegistry/ModuleRegistrar";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { archiveInvoicesJobClass } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/ArchiveInvoicesJob";
import { RebuildLedgerJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/RebuildLedgerJob";
import { SendInvoiceJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/SendInvoiceJob";
import { LedgerClient } from "../fixtures/queue-manager-app/modules/Billing/Infrastructure/Services/LedgerClient";

/**
 * Every reason a schedule is refused at boot, each provoked through the
 * path that refuses it and pinned by its `reason` and by a phrase only
 * that path writes: a refusal that came from an earlier check than the
 * one a case means to reach would name another reason, or lack its
 * phrase. A schedule is fixed once the application has booted, so each
 * of these is a mistake that fails the boot rather than a run months
 * later.
 *
 * The entries are declared as the kernel declares them, through a
 * `QueueManager`'s one schedule registration over the queue manager
 * suite's scanned fixture; a hook's own refusal through the system's
 * `ModuleRegistrar`; and an application booted without the Queue module
 * through the window the kernel gives it then. The builders' range
 * checks, all `invalid-time`, are pinned one by one in
 * `Queue/tests/Unit/Scheduling/ScheduledJob.test.ts`; where the kernel
 * runs the step, in `System/tests/Integration/ScheduleHookBoot.test.ts`.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queue-manager-app", import.meta.url));

/** Tuesday 10 November 2026, 12:00 UTC. */
const NOW: Instant = Instant.fromIso("2026-11-10T12:00:00.000Z");

const BILLING_MODULE = "modules/Billing/BillingModule.ts";
const ACCOUNTS_MODULE = "modules/Accounts/AccountsModule.ts";

const QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
        reports: { driver: "sync" },
        database: { driver: "database", connection: "primary" },
    },
};

const INVOICE = { invoiceId: "inv-1001", amountPence: 1_250 };

/** One reason, provoked through its own path, and a phrase only that path writes. */
type ReasonProvocation = {
    readonly provoke: () => ScheduleDefinitionError;
    readonly phrase: string;
};

/**
 * A schedule as a case reaches it with a class, a payload or options the
 * types refuse: the queue judges each at runtime, which is what a case pins.
 */
type UntypedSchedule = {
    readonly job: (...jobArguments: unknown[]) => unknown;
};

/** A manager's one schedule registration, and the manager that opened it. */
type OpenRegistration = {
    readonly manager: QueueManager;
    readonly container: ServiceContainer;
    readonly window: ScheduleRegistrationWindow;
};

/** A module whose `schedule()` hook declares what a case gives it. */
class DeclaringModule extends Module
{
    public constructor(private readonly declareEntries: (schedule: Schedule) => void)
    {
        super();
    }

    public register(_container: ServiceContainer): void
    {
        // Binds nothing: only its schedule() hook is under test.
    }

    public override schedule(schedule: Schedule): void
    {
        this.declareEntries(schedule);
    }
}

/** A module whose `schedule()` hook is async, so it returns a promise. */
class AsyncSchedulingModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Binds nothing: only its schedule() hook is under test.
    }

    public override async schedule(schedule: Schedule): Promise<void>
    {
        schedule.job(RebuildLedgerJob).hourly();
    }
}

/** A module whose `schedule()` hook returns a thenable that is not a promise. */
class ThenableSchedulingModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Binds nothing: only its schedule() hook is under test.
    }

    public override schedule(_schedule: Schedule): PromiseLike<void>
    {
        return {
            then: function(): PromiseLike<never>
            {
                throw new Error("A schedule() hook's thenable is never awaited, so this never runs.");
            },
        };
    }
}

let fixtureTree: ScannedFixtureTree;
let restoreLogger: () => void = () => {};

/**
 * Opens the one schedule registration of a fresh manager over the
 * fixture's scan, whose application declares `appTimeZone` in
 * `app.timezone`, or none.
 */
function openRegistration(appTimeZone: string | null = "Europe/London"): OpenRegistration
{
    const container = fixtureTree.createContainer();
    const settings = QueueSettings.fromConfig(QUEUE_CONFIG, false, appTimeZone);
    const frameworkJobs = new FrameworkJobRegistry();
    const manager = new QueueManager(settings, container, frameworkJobs);

    // As the Queue module registers it: built by its factory, and found
    // again by the key the registry gives it.
    container.registerFrameworkTransientFactory(
        PruneFinishedJobsJob as unknown as ServiceConstructor<PruneFinishedJobsJob>,
        () => new PruneFinishedJobsJob(manager, settings),
        "PruneFinishedJobsJob"
    );
    frameworkJobs.register(container, PruneFinishedJobsJob, "PruneFinishedJobsJob");

    return { manager: manager, container: container, window: manager.openScheduleRegistration() };
}

/** What closing `window` threw, which must be a `ScheduleDefinitionError`. */
function refusalAtClose(window: ScheduleRegistrationWindow): ScheduleDefinitionError
{
    return FailureCapture.thrown(() => window.close(), ScheduleDefinitionError);
}

/** What `work` threw, which must be a `ScheduleDefinitionError`. */
function refusalOf(work: () => unknown): ScheduleDefinitionError
{
    return FailureCapture.thrown(work, ScheduleDefinitionError);
}

/** The Billing module's schedule, in a fresh registration. */
function billingSchedule(appTimeZone: string | null = "Europe/London"): { readonly schedule: Schedule; readonly registration: OpenRegistration }
{
    const registration = openRegistration(appTimeZone);

    return { schedule: registration.window.scheduleFor(BILLING_MODULE), registration: registration };
}

/** What closing a registration in which the Billing module declared `declare` threw. */
function refusalAtCloseAfter(declare: (schedule: Schedule) => void, appTimeZone: string | null = "Europe/London"): ScheduleDefinitionError
{
    const { schedule, registration } = billingSchedule(appTimeZone);

    declare(schedule);

    return refusalAtClose(registration.window);
}

/** What the system's registrar threw when it ran the schedule() hooks of `modules`, in order. */
function refusalOfHooks(window: ScheduleRegistrationWindow, modules: readonly (readonly [string, Module])[]): ScheduleDefinitionError
{
    const registrar = new ModuleRegistrar(modules.map(([sourceFilePath, moduleInstance]) => ({
        sourceFilePath: sourceFilePath,
        moduleInstance: moduleInstance,
    })));

    return refusalOf(() => registrar.registerSchedules(window));
}

/**
 * The completeness check: a record over the whole reason union, so a
 * reason added to `ScheduleDefinitionReason` fails the type check until
 * it is provoked here, through its own path, with a phrase of its own.
 */
const PROVOCATIONS: Record<ScheduleDefinitionReason, ReasonProvocation> = {
    "unqueueable-job": {
        provoke: () => refusalOf(() => billingSchedule().schedule.job(archiveInvoicesJobClass())),
        phrase: "the queue refused the entry of ArchiveInvoicesJob: ",
    },
    "no-frequency": {
        provoke: () => refusalAtCloseAfter((schedule) => schedule.job(RebuildLedgerJob)),
        phrase: "it was given no frequency, so it would never run.",
    },
    "second-frequency": {
        provoke: () => refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).hourly().daily()),
        phrase: "it was given a frequency twice, through hourly() and then daily().",
    },
    "invalid-time": {
        provoke: () => refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).dailyAt("9am")),
        phrase: "dailyAt() takes a time of day as \"HH:MM\" on the 24-hour clock",
    },
    "invalid-expression": {
        provoke: () => refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).cron("61 9 * * *")),
        phrase: "its cron expression cannot be read. An expression has five fields",
    },
    "invalid-timezone": {
        provoke: () => refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).hourly().timezone("Mars/Olympus")),
        phrase: "its time zone is not a known IANA time zone.",
    },
    "second-timezone": {
        provoke: () => refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).hourly().timezone("UTC").timezone("Europe/London")),
        phrase: "it was given a time zone twice. An entry is read in one zone.",
    },
    "no-future-run": {
        provoke: () => refusalAtCloseAfter((schedule) => schedule.job(RebuildLedgerJob).cron("0 0 30 2 *")),
        phrase: "its expression '0 0 30 2 *' never comes due",
    },
    "duplicate-entry": {
        provoke: () => refusalAtCloseAfter((schedule) =>
        {
            schedule.job(RebuildLedgerJob).hourly();
            schedule.job(RebuildLedgerJob).hourly();
        }),
        phrase: "is declared twice on the connection 'sync' with the same payload",
    },
    "async-schedule-hook": {
        provoke: () => refusalOfHooks(openRegistration().window, [[BILLING_MODULE, new AsyncSchedulingModule()]]),
        phrase: "its schedule() hook returned a promise.",
    },
    "registration-closed": {
        provoke: () =>
        {
            const { schedule, registration } = billingSchedule();

            registration.window.close();

            return refusalOf(() => schedule.job(RebuildLedgerJob));
        },
        phrase: "it was declared after schedule registration closed.",
    },
    "no-queue": {
        provoke: () => refusalOf(() => ScheduleRegistrationWindow.withoutQueue().scheduleFor(BILLING_MODULE).job(RebuildLedgerJob)),
        phrase: "this application booted without the Queue framework module",
    },
};

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
    Clock.bind(new FrozenClock(NOW));
});

afterEach(() =>
{
    resetBoundClock();
    restoreLogger();
});

describe("every reason, provoked through its own path", () =>
{
    test.each(Object.entries(PROVOCATIONS) as [ScheduleDefinitionReason, ReasonProvocation][])(
        "'%s' is refused with its reason and a phrase its path writes",
        (reason, provocation) =>
        {
            const refusal = provocation.provoke();

            expect(refusal.reason).toBe(reason);
            expect(refusal.message).toContain(provocation.phrase);
        }
    );

    test("each reason's phrase is its own: no other reason's refusal writes it", () =>
    {
        const messagesByReason = new Map(
            (Object.entries(PROVOCATIONS) as [ScheduleDefinitionReason, ReasonProvocation][])
                .map(([reason, provocation]) => [reason, provocation.provoke().message])
        );

        for (const [reason, provocation] of Object.entries(PROVOCATIONS) as [ScheduleDefinitionReason, ReasonProvocation][])
        {
            const otherReasonsWritingIt = [...messagesByReason]
                .filter(([otherReason, message]) => otherReason !== reason && message.includes(provocation.phrase))
                .map(([otherReason]) => otherReason);

            expect([reason, otherReasonsWritingIt]).toEqual([reason, []]);
        }
    });
});

describe("unqueueable-job: the queue's own refusal, as the entry is declared", () =>
{
    test.each([
        ["a class no static export reaches", () => archiveInvoicesJobClass(), undefined, undefined, InvalidJobClassError, "ArchiveInvoicesJob"],
        ["a class that is not a job", () => LedgerClient, undefined, undefined, InvalidJobClassError, "LedgerClient"],
        ["one of the framework's own jobs, which a module cannot schedule", () => PruneFinishedJobsJob, undefined, undefined, InvalidJobClassError, "PruneFinishedJobsJob"],
        ["a payload holding a Date", () => SendInvoiceJob, { ...INVOICE, issuedAt: new Date(0) }, undefined, JobPayloadError, "SendInvoiceJob"],
        ["a connection config/queue.ts does not declare", () => RebuildLedgerJob, null, { connection: "nowhere" }, UnknownQueueConnectionError, "RebuildLedgerJob"],
        ["the framework's own queue, voltis", () => RebuildLedgerJob, null, { queue: "voltis" }, QueueOptionInvalidError, "RebuildLedgerJob"],
    ] as const)("%s: refused at job(), before any frequency, with the queue's error as its cause", (_label, jobClass, payload, options, causeClass, className) =>
    {
        const { schedule, registration } = billingSchedule();
        const refusal = refusalOf(() => (schedule as unknown as UntypedSchedule).job(jobClass(), payload, options));

        expect(refusal.reason).toBe("unqueueable-job");
        expect(refusal.declaredBy).toBe(BILLING_MODULE);
        expect(refusal.cause).toBeInstanceOf(causeClass);
        expect(refusal.message).toContain(`the queue refused the entry of ${className}: ${(refusal.cause as Error).message}`);
        // Refused before a draft was begun, so the boot's graph check is not
        // handed the class to walk.
        expect(registration.window.validatedJobClasses()).toEqual([]);
    });

    test("a delay past the latest time the queue can store is refused as the entry is declared, not at a run years later", () =>
    {
        const { schedule } = billingSchedule();
        const delayPastTheRange = Duration.ofMilliseconds(Instant.LATEST.toEpochMilliseconds() - NOW.toEpochMilliseconds() + 1);

        const refusal = refusalOf(() => schedule.job(RebuildLedgerJob, null, { delay: delayPastTheRange }));

        expect(refusal.reason).toBe("unqueueable-job");
        expect(refusal.cause).toBeInstanceOf(QueueOptionInvalidError);
        expect((refusal.cause as QueueOptionInvalidError).option).toBe("delay");
        expect(refusal.message).toContain("would end after 13 September 275760, the latest time the queue can store");
    });

    test("a delay ending exactly at the latest storable time is allowed: the range ends there, inclusive", () =>
    {
        const { schedule, registration } = billingSchedule();
        const delayToTheEnd = Duration.ofMilliseconds(Instant.LATEST.toEpochMilliseconds() - NOW.toEpochMilliseconds());

        schedule.job(RebuildLedgerJob, null, { delay: delayToTheEnd, maxAttempts: 1 }).hourly();
        registration.window.close();

        expect(registration.manager.scheduleEntriesFor("sync").map((entry) => entry.work.options.delayMs))
            .toEqual([delayToTheEnd.toMilliseconds()]);
    });

    test("an application's job declared on the framework's own schedule is refused as not one of the framework's jobs", () =>
    {
        const { manager } = openRegistration();
        const frameworkSchedule = manager.connectFrameworkJobs().schedule("The Queue framework module");

        const refusal = refusalOf(() => frameworkSchedule.job(RebuildLedgerJob));

        expect(refusal.reason).toBe("unqueueable-job");
        expect(refusal.declaredBy).toBe("The Queue framework module");
        expect(refusal.cause).toBeInstanceOf(InvalidJobClassError);
        expect((refusal.cause as InvalidJobClassError).reason).toBe("not-a-framework-job");
    });
});

describe("no-frequency and second-frequency: an entry has exactly one frequency", () =>
{
    test("an entry given no frequency is found when registration closes, since a builder cannot know it is finished", () =>
    {
        const { schedule, registration } = billingSchedule();

        schedule.job(RebuildLedgerJob);

        const refusal = refusalAtClose(registration.window);

        expect(refusal.reason).toBe("no-frequency");
        expect(refusal.declaredBy).toBe(BILLING_MODULE);
        expect(refusal.message).toBe(
            `${BILLING_MODULE} declared a schedule the queue refuses: for the entry of RebuildLedgerJob, it was given no ` +
            "frequency, so it would never run. End the entry with one, such as .hourly(), .dailyAt(\"09:00\") or " +
            ".cron(\"0 9 * * *\")."
        );
    });

    test("a second frequency is refused as it is given, naming both builder methods", () =>
    {
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).cron("0 9 * * *").weeklyOn([], "09:00"));

        // The list is judged first, so a second frequency that is itself
        // wrong is refused for what is wrong with it.
        expect(refusal.reason).toBe("invalid-time");

        const secondFrequency = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).cron("0 9 * * *").weekdays());

        expect(secondFrequency.reason).toBe("second-frequency");
        expect(secondFrequency.message).toContain("through cron() and then weekdays()");
        expect(secondFrequency.message).toContain("An entry has one frequency; declare a second entry for a second one.");
    });

    test("the same frequency given twice is still a second frequency", () =>
    {
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).hourly().hourly());

        expect(refusal.reason).toBe("second-frequency");
        expect(refusal.message).toContain("through hourly() and then hourly()");
    });
});

describe("invalid-expression: a cron expression Bun's parser cannot read", () =>
{
    test.each([
        ["a minute out of range", "61 9 * * *"],
        ["four fields", "0 9 * *"],
        ["an empty string", ""],
        ["a nickname the parser does not know", "@reboot"],
        ["a field holding a NUL", "0 9 * * *\x00"],
        ["a field holding a lone surrogate", "0 9 * * \uD800"],
    ] as const)("%s is refused, with the parser's own error as its cause", (_label, expression) =>
    {
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).cron(expression));

        expect(refusal.reason).toBe("invalid-expression");
        expect(refusal.message).toContain("its cron expression cannot be read. An expression has five fields: minute, hour, day of the month, month and weekday.");
        expect(refusal.cause).toBeInstanceOf(Error);
        expect(refusal.message).toContain((refusal.cause as Error).message);
    });

    test("an expression with a seconds field is refused, so no schedule runs more often than once a minute", () =>
    {
        // This case exists to fail if a Bun upgrade starts accepting a
        // six-field expression. The occurrence search, the claims that let
        // one worker queue each run, and the documentation all assume runs
        // at least a minute apart. Allowing sub-minute schedules must then
        // be a decision made on purpose, with those revisited, rather than
        // something an upgrade brings in unnoticed.
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).cron("*/10 * * * * *"));

        expect(refusal.reason).toBe("invalid-expression");
        expect(refusal.message).toContain("its cron expression cannot be read");
    });

    test("a cron() argument that is not a string is refused before the parser sees it", () =>
    {
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).cron(42 as unknown as string));

        expect(refusal.reason).toBe("invalid-expression");
        expect(refusal.message).toContain("cron() takes a cron expression as a string, such as \"0 9 * * *\".");
        expect(refusal.cause).toBeUndefined();
    });
});

describe("invalid-timezone and second-timezone: an entry is read in one zone the runtime knows", () =>
{
    test("a zone name in the wrong case is refused as it is given, the zone check's own error its cause", () =>
    {
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).hourly().timezone("europe/london"));

        expect(refusal.reason).toBe("invalid-timezone");
        expect(refusal.message).toContain("its time zone is not a known IANA time zone. Use a name such as 'Europe/London' or 'UTC'.");
        expect((refusal.cause as Error).message).toContain("Did you mean 'Europe/London'?");
    });

    test("a zone that is not a string is refused, asking for an IANA name", () =>
    {
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).hourly().timezone(60 as unknown as string));

        expect(refusal.reason).toBe("invalid-timezone");
        expect(refusal.message).toContain("its time zone must be an IANA time zone name, such as 'Europe/London'.");
    });

    test("a fixed offset the zone check accepts but Bun's cron parser cannot read is refused when registration closes", () =>
    {
        const { schedule, registration } = billingSchedule();

        // Accepted as it is given: the framework's zone check allows a
        // fixed offset, which Bun's cron parser does not.
        schedule.job(RebuildLedgerJob).hourly().timezone("+05:30");

        const refusal = refusalAtClose(registration.window);

        expect(refusal.reason).toBe("invalid-timezone");
        expect(refusal.message).toContain("its time zone '+05:30' is not one this runtime can read a schedule in.");
        expect(refusal.message).toContain((refusal.cause as Error).message);
    });

    test("an entry naming no zone, in an application that declares none, is refused when registration closes", () =>
    {
        const refusal = refusalAtCloseAfter((schedule) => schedule.job(RebuildLedgerJob).hourly(), null);

        expect(refusal.reason).toBe("invalid-timezone");
        expect(refusal.message).toContain(
            "it names no time zone, and the application declares no default in 'app.timezone'. Give the entry one " +
            "with .timezone(), or set APP_TIMEZONE."
        );
    });

    test("an entry naming no zone, in an application whose own zone is unknown, is refused naming app.timezone", () =>
    {
        const refusal = refusalAtCloseAfter((schedule) => schedule.job(RebuildLedgerJob).hourly(), "Mars/Olympus");

        expect(refusal.reason).toBe("invalid-timezone");
        expect(refusal.message).toContain("the application's default time zone, 'app.timezone', is not a known IANA time zone.");
    });

    test("an entry naming its own zone does not need the application's, even an unknown one", () =>
    {
        const { schedule, registration } = billingSchedule("Mars/Olympus");

        schedule.job(RebuildLedgerJob).hourly().timezone("UTC");
        registration.window.close();

        expect(registration.manager.scheduleEntriesFor("sync").map((entry) => entry.occurrences.timeZone)).toEqual(["UTC"]);
    });

    test("a second zone is refused, even when it names the same zone again", () =>
    {
        const refusal = refusalOf(() => billingSchedule().schedule.job(RebuildLedgerJob).timezone("UTC").timezone("UTC"));

        expect(refusal.reason).toBe("second-timezone");
        expect(refusal.message).toContain("it was given a time zone twice. An entry is read in one zone.");
    });
});

describe("no-future-run: an expression that never comes due", () =>
{
    test.each([
        ["the 30th of February", "0 0 30 2 *"],
        ["the 31st of April", "0 9 31 4 *"],
    ] as const)("%s is read without complaint and refused when registration closes", (_label, expression) =>
    {
        const { schedule, registration } = billingSchedule();

        schedule.job(RebuildLedgerJob).cron(expression);

        const refusal = refusalAtClose(registration.window);

        expect(refusal.reason).toBe("no-future-run");
        expect(refusal.message).toContain(`its expression '${expression}' never comes due, as a day no month has never does.`);
    });
});

describe("duplicate-entry: the same job, payload, connection, frequency and zone, declared twice", () =>
{
    test("two modules declaring the same entry are refused when registration closes, naming both and the connection", () =>
    {
        const registration = openRegistration();

        registration.window.scheduleFor(BILLING_MODULE).job(SendInvoiceJob, INVOICE, { connection: "reports" }).dailyAt("09:00");
        registration.window.scheduleFor(ACCOUNTS_MODULE).job(SendInvoiceJob, INVOICE, { connection: "reports" }).dailyAt("09:00");

        const refusal = refusalAtClose(registration.window);

        expect(refusal.reason).toBe("duplicate-entry");
        expect(refusal.declaredBy).toBe(ACCOUNTS_MODULE);
        expect(refusal.message).toBe(
            `${ACCOUNTS_MODULE} declared a schedule the queue refuses: the entry of SendInvoiceJob with the frequency ` +
            "'0 9 * * *' in Europe/London is declared twice on the connection 'reports' with the same payload, the " +
            `first time by ${BILLING_MODULE}. Each run would be queued once, so declare it once.`
        );
    });

    test.each([
        ["the payload's keys written in another order", { amountPence: 1_250, invoiceId: "inv-1001" }, undefined],
        ["another queue, which is not part of what makes an entry the one it is", INVOICE, { queue: "invoices" }],
        ["another number of attempts", INVOICE, { maxAttempts: 7 }],
    ] as const)("%s is still the same entry", (_label, secondPayload, secondOptions) =>
    {
        const refusal = refusalAtCloseAfter((schedule) =>
        {
            schedule.job(SendInvoiceJob, INVOICE).dailyAt("09:00");
            schedule.job(SendInvoiceJob, secondPayload, secondOptions).dailyAt("09:00");
        });

        expect(refusal.reason).toBe("duplicate-entry");
    });

    test("an expression written otherwise that comes due at the same times is the same entry, refused naming both ways it was written", () =>
    {
        const refusal = refusalAtCloseAfter((schedule) =>
        {
            schedule.job(SendInvoiceJob, INVOICE).weeklyOn(Weekday.Monday, "09:00");
            schedule.job(SendInvoiceJob, INVOICE).cron("0 9 * * MON");
        });

        expect(refusal.reason).toBe("duplicate-entry");
        expect(refusal.message).toBe(
            `${BILLING_MODULE} declared a schedule the queue refuses: the entry of SendInvoiceJob with the frequency ` +
            "'0 9 * * MON' in Europe/London comes due at the same times as its entry with the frequency '0 9 * * 1', " +
            `declared by ${BILLING_MODULE} on the connection 'sync' with the same payload. The two are one entry ` +
            "written two ways, so declare it once."
        );
    });

    test.each([
        ["dailyAt() and a cron listing every weekday", (schedule: Schedule) => schedule.job(RebuildLedgerJob).cron("0 9 * * 0-6")],
        ["dailyAt() and a cron with leading zeros", (schedule: Schedule) => schedule.job(RebuildLedgerJob).cron("00 09 * * *")],
        ["dailyAt() and a cron listing every day of the month", (schedule: Schedule) => schedule.job(RebuildLedgerJob).cron("0 9 1-31 * *")],
    ] as const)("%s are the same entry", (_label, declareSecond) =>
    {
        const refusal = refusalAtCloseAfter((schedule) =>
        {
            schedule.job(RebuildLedgerJob).dailyAt("09:00");
            declareSecond(schedule);
        });

        expect(refusal.reason).toBe("duplicate-entry");
        expect(refusal.message).toContain("comes due at the same times as its entry with the frequency '0 9 * * *'");
    });

    test("a cron of Mondays and one of every date or Mondays look alike but are two entries, and both are kept", () =>
    {
        const { schedule, registration } = billingSchedule();

        // With both day fields used, a day is due when either matches, so
        // the second comes due every day.
        schedule.job(RebuildLedgerJob).cron("0 9 * * 1");
        schedule.job(RebuildLedgerJob).cron("0 9 1-31 * 1");
        registration.window.close();

        expect(registration.manager.scheduleEntriesFor("sync").map((entry) => entry.occurrences.expression)).toEqual(["0 9 * * 1", "0 9 1-31 * 1"]);
    });

    test("dailyAt(\"00:00\") and daily() are the same entry", () =>
    {
        const refusal = refusalAtCloseAfter((schedule) =>
        {
            schedule.job(RebuildLedgerJob).daily();
            schedule.job(RebuildLedgerJob).dailyAt("00:00");
        });

        expect(refusal.reason).toBe("duplicate-entry");
    });

    test.each([
        ["another payload", (schedule: Schedule) => schedule.job(SendInvoiceJob, { ...INVOICE, invoiceId: "inv-1002" }).dailyAt("09:00")],
        ["another connection", (schedule: Schedule) => schedule.job(SendInvoiceJob, INVOICE, { connection: "reports" }).dailyAt("09:00")],
        ["another time", (schedule: Schedule) => schedule.job(SendInvoiceJob, INVOICE).dailyAt("09:01")],
        ["another zone", (schedule: Schedule) => schedule.job(SendInvoiceJob, INVOICE).dailyAt("09:00").timezone("UTC")],
    ] as const)("the same job with %s is a second entry, and both are kept", (_label, declareSecond) =>
    {
        const { schedule, registration } = billingSchedule();

        schedule.job(SendInvoiceJob, INVOICE).dailyAt("09:00");
        declareSecond(schedule);
        registration.window.close();

        const entries = [...registration.manager.scheduleEntriesFor("sync"), ...registration.manager.scheduleEntriesFor("reports")];

        expect(entries).toHaveLength(2);
        expect(new Set(entries.map((entry) => entry.taskKey)).size).toBe(2);
    });
});

describe("async-schedule-hook: a hook runs, and declares, synchronously", () =>
{
    test("a hook that returns a promise fails the boot, naming its module, and the modules after it are not run", () =>
    {
        const hooksRun: string[] = [];
        const registration = openRegistration();

        const refusal = refusalOfHooks(registration.window, [
            ["modules/Accounts/AccountsModule.ts", new DeclaringModule(() => hooksRun.push("Accounts"))],
            [BILLING_MODULE, new AsyncSchedulingModule()],
            ["modules/Reports/ReportsModule.ts", new DeclaringModule(() => hooksRun.push("Reports"))],
        ]);

        expect(refusal.reason).toBe("async-schedule-hook");
        expect(refusal.declaredBy).toBe(BILLING_MODULE);
        expect(refusal.message).toBe(
            `${BILLING_MODULE} declared a schedule the queue refuses: its schedule() hook returned a promise. ` +
            "Registration closes once every module's hook has returned, so declare the hook without async and " +
            "declare its entries synchronously."
        );
        expect(hooksRun).toEqual(["Accounts"]);
    });

    test("a hook that returns a thenable which is not a promise is refused alike", () =>
    {
        const refusal = refusalOfHooks(openRegistration().window, [[BILLING_MODULE, new ThenableSchedulingModule()]]);

        expect(refusal.reason).toBe("async-schedule-hook");
    });

    test("a hook that returns no promise is run with a schedule of its own, named by its module's file", () =>
    {
        const registration = openRegistration();
        const registrar = new ModuleRegistrar([
            { sourceFilePath: BILLING_MODULE, moduleInstance: new DeclaringModule((schedule) => schedule.job(RebuildLedgerJob).hourly()) },
            { sourceFilePath: ACCOUNTS_MODULE, moduleInstance: new DeclaringModule((schedule) => schedule.job(RebuildLedgerJob).hourly()) },
        ]);

        registrar.registerSchedules(registration.window);

        // The same entry from the two modules is refused naming each by its file.
        const refusal = refusalAtClose(registration.window);

        expect(refusal.declaredBy).toBe(ACCOUNTS_MODULE);
        expect(refusal.message).toContain(`the first time by ${BILLING_MODULE}`);
    });
});

describe("registration-closed: the schedule is fixed once every hook has returned", () =>
{
    test("a schedule kept past its hook declares nothing once registration has closed", () =>
    {
        const { schedule, registration } = billingSchedule();

        schedule.job(RebuildLedgerJob).hourly();
        registration.window.close();

        const refusal = refusalOf(() => schedule.job(SendInvoiceJob, INVOICE).daily());

        expect(refusal.reason).toBe("registration-closed");
        expect(refusal.message).toContain(
            "it was declared after schedule registration closed. Schedules are declared only inside a module's " +
            "schedule() hook, which runs once while the application boots."
        );
        expect(registration.manager.scheduleEntriesFor("sync").map((entry) => entry.work.className)).toEqual(["RebuildLedgerJob"]);
        expect(registration.window.validatedJobClasses()).toEqual([RebuildLedgerJob]);
    });

    test.each([
        ["given a second frequency", (kept: ReturnType<Schedule["job"]>) => kept.daily()],
        ["given a time zone", (kept: ReturnType<Schedule["job"]>) => kept.timezone("UTC")],
    ] as const)("an entry's builder kept past its hook is refused when %s, before any other check, and the entry is unchanged", (_label, change) =>
    {
        const { schedule, registration } = billingSchedule();
        const kept = schedule.job(RebuildLedgerJob).hourly();

        registration.window.close();

        const refusal = refusalOf(() => change(kept));

        expect(refusal.reason).toBe("registration-closed");
        expect(refusal.message).toContain("it was changed after schedule registration closed.");

        const [entry] = registration.manager.scheduleEntriesFor("sync");

        expect([entry?.occurrences.expression, entry?.occurrences.timeZone]).toEqual(["0 * * * *", "Europe/London"]);
    });

    test("the framework's own schedule is fixed with the rest", () =>
    {
        const { manager, window } = openRegistration();
        const frameworkSchedule = manager.connectFrameworkJobs().schedule("The Queue framework module");

        frameworkSchedule.job(PruneFinishedJobsJob, null, { connection: "database" }).hourly().timezone("UTC");
        window.close();

        // Declared in time, it is kept under the framework's own prefix, and
        // its class, built by its factory, is no root of the graph check.
        expect(manager.scheduleEntriesFor("database").map((entry) => entry.taskKey.startsWith("voltis:"))).toEqual([true]);
        expect(window.validatedJobClasses()).toEqual([]);

        const refusal = refusalOf(() => frameworkSchedule.job(PruneFinishedJobsJob, null, { connection: "database" }));

        expect(refusal.reason).toBe("registration-closed");
        expect(refusal.declaredBy).toBe("The Queue framework module");
    });
});

describe("no-queue: an application booted without the Queue module", () =>
{
    test("every module's entry is refused as it is declared, naming the module, so none is silently ignored", () =>
    {
        const window = ScheduleRegistrationWindow.withoutQueue();

        for (const moduleLabel of [BILLING_MODULE, ACCOUNTS_MODULE])
        {
            const refusal = refusalOf(() => window.scheduleFor(moduleLabel).job(RebuildLedgerJob));

            expect([refusal.reason, refusal.declaredBy]).toEqual(["no-queue", moduleLabel]);
            expect(refusal.message).toBe(
                `${moduleLabel} declared a schedule the queue refuses: this application booted without the Queue ` +
                "framework module, so nothing would run what it schedules."
            );
        }
    });

    test("a module that schedules nothing boots: the window names no class to walk and closes without complaint", () =>
    {
        const window = ScheduleRegistrationWindow.withoutQueue();

        window.scheduleFor(BILLING_MODULE);
        window.close();

        expect(window.validatedJobClasses()).toEqual([]);
    });
});
