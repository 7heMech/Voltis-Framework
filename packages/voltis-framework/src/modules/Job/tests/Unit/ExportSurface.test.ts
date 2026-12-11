import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { JobError } from "#voltis/modules/Job/Errors/JobError";
import { JobPayloadError } from "#voltis/modules/Job/Errors/JobPayloadError";
import { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";
import { JobKernelDefinition } from "#voltis/modules/Job/JobKernelDefinition";
import { JobOutcome } from "#voltis/modules/Job/JobOutcome";
import * as jobBarrel from "#voltis/modules/Job/main";
import type {
    JobClass,
    JobContext,
    JobExceptionHandlerConstructor,
    JobExceptionHandlerMapping,
    WorkerLossReason,
} from "#voltis/modules/Job/main";
import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * `voltis/job`, the job channel's public surface: what a job reads and
 * returns, how it retries, how an application handles its failures, and
 * the error family. Everything that runs a job — the kernel, the
 * invokers, the guard, the framework job registry, the payload codec —
 * stays off it. `config/queue.ts` imports `Backoff` and `LeaseLost` from
 * it while the config files load, before anything has booted, so what
 * the barrel loads is pinned too: none of the modules that need a booted
 * application, or that load the config files themselves.
 */

const graph = RuntimeImportGraph.ofFramework();
const BARREL_PATH = join(graph.modulesRoot, "Job/main.ts");

/**
 * What the barrel may load, as paths under `src/modules`: the Job
 * module's own files, the datetime primitives a `Backoff` is built from
 * (which read their defaults through the config helper), the shared
 * exception and kernel bases, and the `Result` value.
 */
const LOADABLE_PREFIXES = [
    "Job/",
    "DateTime/",
    "Config/",
    "ExceptionHandling/",
    "Utilities/",
];
const LOADABLE_FILES = [
    "System/KernelDefinition.ts",
];

/** The Job module's runtime, which config load must never evaluate. */
const RUNTIME_FILES = [
    "Job/JobKernel.ts",
    "Job/JobClassGuard.ts",
    "Job/FrameworkJobRegistry.ts",
    "Job/JobContext.ts",
    "Job/Invocation/JobActionInvoker.ts",
    "Job/Invocation/QueuedListenerInvoker.ts",
    "Job/ExceptionHandling/JobExceptionResolver.ts",
    "Job/ExceptionHandling/DefaultJobExceptionHandler.ts",
    "Job/ExceptionHandling/writeJobExceptionReport.ts",
    "Job/Payload/JobPayloadCodec.ts",
    "Job/Payload/QueuedListenerPayload.ts",
];

function isLoadable(modulesRelativePath: string): boolean
{
    return LOADABLE_FILES.includes(modulesRelativePath)
        || LOADABLE_PREFIXES.some((prefix) => modulesRelativePath.startsWith(prefix));
}

describe("voltis/job export surface", () =>
{
    test("the runtime surface is exactly the deliberate public API, so an addition or a leak fails here", () =>
    {
        // Type-only exports carry no runtime key; this pins every value
        // the barrel ships. A new export is a public-API decision.
        expect(Object.keys(jobBarrel).toSorted()).toEqual([
            "Backoff",
            "InvalidBackoffError",
            "InvalidJobClassError",
            "InvalidJobOutcomeError",
            "JobClassNotFoundError",
            "JobError",
            "JobExceptionHandler",
            "JobKernelDefinition",
            "JobOutcome",
            "JobPayloadError",
            "JobTimedOutError",
            "JobWorkerLostError",
            "LeaseLost",
        ]);
    });

    test("the barrel re-exports the classes the runtime uses, so a userland mapping and an instanceof check meet the same identity", () =>
    {
        expect(jobBarrel.Backoff).toBe(Backoff);
        expect(jobBarrel.LeaseLost).toBe(LeaseLost);
        expect(jobBarrel.JobOutcome).toBe(JobOutcome);
        expect(jobBarrel.JobExceptionHandler).toBe(JobExceptionHandler);
        expect(jobBarrel.JobKernelDefinition).toBe(JobKernelDefinition);
        expect(jobBarrel.JobError).toBe(JobError);

        // `{ exceptions: [JobError] }` in an app's JobKernel must match the
        // errors the runtime throws: one class, not a parallel copy.
        expect(new JobPayloadError("payload.user", "request-owned", "job")).toBeInstanceOf(jobBarrel.JobError);
        expect(new jobBarrel.JobTimedOutError("SendReceiptJob", 1_000)).toBeInstanceOf(JobError);
    });

    test("the types a job and its handlers are written against are nameable from the barrel, and stay type-only", () =>
    {
        // Compile-time half, held by `bun run typecheck`: each type-only
        // import above resolves from the barrel.
        const lossReasons: readonly WorkerLossReason[] = ["attempts-used", "lease-lost", "run-once-started", "run-once-reclaims-used"];
        const writtenAgainst: readonly [
            JobClass,
            JobContext,
            JobExceptionHandlerConstructor,
            JobExceptionHandlerMapping,
        ] | null = null;

        expect([lossReasons.length, writtenAgainst]).toEqual([4, null]);

        // Runtime half. `JobContext` is a class, exported as a type only:
        // the kernel builds every context, so userland never constructs one.
        for (const typeName of [
            "JobContext",
            "JobClass",
            "JobExceptionHandlerConstructor",
            "JobExceptionHandlerMapping",
            "WorkerLossReason",
        ])
        {
            expect(typeName in jobBarrel).toBe(false);
        }
    });

    test("nothing that runs a job, and none of the framework's own wiring errors, leaks onto the barrel", () =>
    {
        for (const internalName of [
            "JobKernel",
            "JobClassGuard",
            "FrameworkJobRegistry",
            "FrameworkJobRegistrationError",
            "JobActionInvoker",
            "QueuedListenerInvoker",
            "JobExceptionResolver",
            "DefaultJobExceptionHandler",
            "writeJobExceptionReport",
            "JobPayloadCodec",
            "QueuedListenerPayload",
            "JobProtocol",
        ])
        {
            expect(internalName in jobBarrel).toBe(false);
        }
    });

    test("loading the barrel loads only the Job module's values, the datetime primitives and the shared bases, so config/queue.ts can import it before anything boots", () =>
    {
        const closure = graph.runtimeClosureOf(BARREL_PATH);
        const outsideTheList = closure.filter((modulesRelativePath) => isLoadable(modulesRelativePath) === false);

        // A new entry is a deliberate act: every app evaluates it while
        // its config files load, with no container, logger or database.
        expect(outsideTheList).toEqual([]);
    });

    test("loading the barrel never evaluates the job runtime: the kernel, the invokers, the guard, the registry or the codec", () =>
    {
        const closure = graph.runtimeClosureOf(BARREL_PATH);

        expect(closure.filter((modulesRelativePath) => RUNTIME_FILES.includes(modulesRelativePath))).toEqual([]);
    });

    test("the closure walk reaches what config/queue.ts imports, so the clean results above are real ones", () =>
    {
        const closure = graph.runtimeClosureOf(BARREL_PATH);

        expect(closure).toContain("Job/main.ts");
        expect(closure).toContain("Job/Backoff.ts");
        expect(closure).toContain("Job/Enums/LeaseLost.ts");
        expect(closure).toContain("DateTime/Duration.ts");

        // Every name in the runtime list is a real file, so its absence
        // from the closure is not a typo's.
        const jobModuleFiles = graph.sourceFilesUnder(join(graph.modulesRoot, "Job"))
            .map((filePath) => graph.relativeToModules(filePath));

        for (const runtimeFile of RUNTIME_FILES)
        {
            expect(jobModuleFiles).toContain(runtimeFile);
        }
    });

    test("package.json maps './job' to the module barrel, so userland 'voltis/job' imports resolve", () =>
    {
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./job"]).toBe("./src/modules/Job/main.ts");
    });
});
