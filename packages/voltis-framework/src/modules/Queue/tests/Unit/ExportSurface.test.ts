import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import { JobFailureKind } from "#voltis/modules/Queue/Enums/JobFailureKind";
import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";
import { QueueOptionInvalidError } from "#voltis/modules/Queue/Errors/QueueOptionInvalidError";
import { queue } from "#voltis/modules/Queue/Helpers/queue";
import { Queue } from "#voltis/modules/Queue/Queue";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import * as queueBarrel from "#voltis/modules/Queue/main";
import type {
    DatabaseQueueConnectionConfig,
    QueueArguments,
    QueueConfigShape,
    QueueConnectionConfig,
    QueueFinishedJobsConfig,
    QueueJobDefaultsConfig,
    QueueOptions,
    QueueTableNames,
    QueueWiringReason,
    QueueWorkerConfig,
    Schedule,
    ScheduleDefinitionReason,
    ScheduledJob,
    SyncQueueConnectionConfig,
} from "#voltis/modules/Queue/main";
import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * `voltis/queue`, the queue's public surface: the facade, the helper and
 * the manager an application queues jobs through, the error family, the
 * failure kinds a dashboard reads, and the types a call, a `schedule()`
 * hook and `config/queue.ts` are written against. Everything that runs
 * the queue — the gateway the bases use, the framework module, the
 * option and config judges, the drivers, the worker, the supervisor and
 * the schedule's machinery — stays off it, so none of it becomes an
 * API an application can lean on by accident.
 */

const graph = RuntimeImportGraph.ofFramework();

/**
 * What the queue keeps to itself, each the name of a class or value a
 * file under `Queue/` declares, so its absence from the barrel is a
 * real one.
 */
const INTERNAL_NAMES = [
    // Reached by the bases and the framework, never by an application.
    "QueueGateway",
    "QueueFrameworkModule",
    "QueueSettings",
    "PruneFinishedJobsJob",
    // The judges and builders behind a push.
    "QueueValueDomain",
    "JobOptionResolver",
    "JobEnvelopeFactory",
    "QueueConfigValidator",
    "JobPlacement",
    "SyncJobChain",
    "FailureText",
    // The drivers.
    "SyncQueueDriver",
    "SyncJobRunner",
    "DatabaseQueueDriver",
    "DatabaseLeaseRenewer",
    "JobRowReader",
    "QueueTables",
    "QueueSchemaSql",
    "QueueTableInstaller",
    "QueueTableInspector",
    // The history.
    "DatabaseJobHistory",
    "FinishedJobPruning",
    "UnservedWork",
    // The worker.
    "QueueWorker",
    "LeaseKeeper",
    "LeaseThread",
    "DeadlineTimer",
    // The supervisor.
    "QueueSupervisor",
    "RestartPolicy",
    "WorkerSpawner",
    "WorkerReporter",
    "WorkerMessageProtocol",
    "WorkerStopBudget",
    "QueuePidFile",
    "QueueCaptureLog",
    "QueueStatusFile",
    "QueueInstanceFileGuard",
    "WorkerSlotState",
    // The schedule's machinery; its two builders are exported as types only.
    "ScheduleRegistry",
    "ScheduleRunner",
    "ScheduleOccurrences",
    "ScheduleRegistrationWindow",
    "ScheduleDraft",
    "ScheduleTaskKey",
    // Errors only the framework's own worker can meet, which say so.
    "LeaseKeeperMisuseError",
    "LeaseRenewalUnconfirmedError",
    "LeaseThreadBootRefusedError",
    // Met only by the queue's control commands, which run outside any
    // application, so no handler an application declares ever sees it.
    "QueueInstanceFileError",
];

/** The slot's accessor functions, which only the facade, the helper and the gateway read. */
const SLOT_ACCESSOR_NAMES = ["setGlobalQueueManager", "getGlobalQueueManager", "hasGlobalQueueManager", "resetGlobalQueueManager"];

describe("voltis/queue export surface", () =>
{
    test("the runtime surface is exactly the deliberate public API, so an addition or a leak fails here", () =>
    {
        // Type-only exports carry no runtime key; this pins every value
        // the barrel ships. A new export is a public-API decision.
        expect(Object.keys(queueBarrel).toSorted()).toEqual([
            "InvalidJobRowError",
            "JobFailureKind",
            "LeaseThreadStartError",
            "Queue",
            "QueueClosedError",
            "QueueConfigInvalidError",
            "QueueConfigMissingError",
            "QueueDriverNotWorkableError",
            "QueueError",
            "QueueManager",
            "QueueOptionInvalidError",
            "QueuePushInManualTransactionError",
            "QueueStoreUnreachableError",
            "QueueTableMismatchError",
            "QueueTablesMissingError",
            "QueueWiringError",
            "ScheduleDefinitionError",
            "SyncJobDepthExceededError",
            "UnknownQueueConnectionError",
            "queue",
        ]);
    });

    test("the barrel re-exports the values the runtime uses, so a userland mapping and an instanceof check meet the same identity", () =>
    {
        expect(queueBarrel.Queue).toBe(Queue);
        expect(queueBarrel.queue).toBe(queue);
        expect(queueBarrel.QueueManager).toBe(QueueManager);
        expect(queueBarrel.QueueError).toBe(QueueError);
        expect(queueBarrel.JobFailureKind).toBe(JobFailureKind);

        // `{ exceptions: [QueueError] }` in an app's kernel must match the
        // errors the queue throws: one class, not a parallel copy.
        expect(new QueueOptionInvalidError("SendReceiptJob", "job", "delay", "is wrong.")).toBeInstanceOf(queueBarrel.QueueError);
        expect(new queueBarrel.UnknownQueueConnectionError("redis", ["sync"])).toBeInstanceOf(QueueError);
    });

    test("the failure kinds are the values failed_jobs.failure_kind holds", () =>
    {
        expect(queueBarrel.JobFailureKind).toEqual({ Failed: "failed", OutcomeUnknown: "outcome-unknown" });
    });

    test("the types a call, a schedule() hook and config/queue.ts are written against are nameable from the barrel, and stay type-only", () =>
    {
        // Compile-time half, held by `bun run typecheck`: each type-only
        // import above resolves from the barrel.
        const wiringReasons: readonly QueueWiringReason[] = ["job-kernel-not-connected"];
        const definitionReasons: readonly ScheduleDefinitionReason[] = ["no-frequency"];
        const callOptions: QueueOptions = { queue: "reports" };
        const callArguments: QueueArguments<null> = [];
        const writtenAgainst: readonly [
            Schedule,
            ScheduledJob,
            QueueConfigShape,
            QueueConnectionConfig,
            SyncQueueConnectionConfig,
            DatabaseQueueConnectionConfig,
            QueueTableNames,
            QueueJobDefaultsConfig,
            QueueWorkerConfig,
            QueueFinishedJobsConfig,
        ] | null = null;

        expect([wiringReasons.length, definitionReasons.length, callOptions.queue, callArguments.length, writtenAgainst])
            .toEqual([1, 1, "reports", 0, null]);

        // Runtime half. `Schedule` and `ScheduledJob` are classes, exported
        // as types only: the framework builds them, and a hook only
        // annotates its parameter.
        for (const typeName of [
            "Schedule",
            "ScheduledJob",
            "ScheduleDefinitionReason",
            "QueueOptions",
            "QueueArguments",
            "QueueWiringReason",
            "QueueConfigShape",
            "QueueConnectionConfig",
        ])
        {
            expect(typeName in queueBarrel).toBe(false);
        }
    });

    test("nothing that runs the queue leaks onto the barrel: the gateway, the module, the judges, the drivers, the worker, the supervisor", () =>
    {
        for (const internalName of [...INTERNAL_NAMES, ...SLOT_ACCESSOR_NAMES])
        {
            expect(internalName in queueBarrel).toBe(false);
        }
    });

    test("every internal name above is a file the Queue module has, so its absence from the barrel is not a typo's", () =>
    {
        const queueFileNames = graph.sourceFilesUnder(join(graph.modulesRoot, "Queue"))
            .filter((filePath) => filePath.includes("/tests/") === false)
            .map((filePath) => basename(filePath, ".ts"));

        for (const internalName of INTERNAL_NAMES)
        {
            expect(queueFileNames).toContain(internalName);
        }

        const accessorSource = readFileSync(join(graph.modulesRoot, "Queue/Internal/GlobalQueueManagerAccessor.ts"), "utf-8");

        for (const accessorName of SLOT_ACCESSOR_NAMES)
        {
            expect(accessorSource).toContain(`export function ${accessorName}(`);
        }
    });

    test("every error class under Errors/ is either on the barrel or named above as internal, so a new error is a decision", () =>
    {
        const errorClassNames = graph.sourceFilesUnder(join(graph.modulesRoot, "Queue/Errors"))
            .map((filePath) => basename(filePath, ".ts"));
        const undecided = errorClassNames.filter((className) => (className in queueBarrel) === false && INTERNAL_NAMES.includes(className) === false);

        expect(undecided).toEqual([]);
        expect(errorClassNames.length).toBeGreaterThan(0);
    });

    test("package.json maps './queue' to the module barrel, so userland 'voltis/queue' imports resolve", () =>
    {
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./queue"]).toBe("./src/modules/Queue/main.ts");
    });
});
