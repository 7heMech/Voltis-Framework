import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import type { CompiledDependencyMapArtefacts } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ClassPlacement } from "@voltis/modules/Container/Types/ClassPlacement";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { WarmCacheJob } from "../fixtures/class-placement/bootstrap/WarmCacheJob";
import { NotifyJob as BillingNotifyJob } from "../fixtures/class-placement/modules/Billing/Application/Jobs/NotifyJob";
import { billingReconcileJobClass } from "../fixtures/class-placement/modules/Billing/Application/Jobs/ReconcileJob";
import { archiveReportJobClass } from "../fixtures/class-placement/modules/Reports/Application/Jobs/ArchiveReportJob";
import { BuildReportJob } from "../fixtures/class-placement/modules/Reports/Application/Jobs/BuildReportJob";
import { digestReportJobClass } from "../fixtures/class-placement/modules/Reports/Application/Jobs/DigestReportJob";
import { ExportListJob } from "../fixtures/class-placement/modules/Reports/Application/Jobs/ExportListJob";
import { NotifyJob as ReportsNotifyJob } from "../fixtures/class-placement/modules/Reports/Application/Jobs/NotifyJob";
import PurgeReportsJob from "../fixtures/class-placement/modules/Reports/Application/Jobs/PurgeReportsJob";
import { ReconcileJob as ReportsReconcileJob } from "../fixtures/class-placement/modules/Reports/Application/Jobs/ReconcileJob";
import { RenderReport } from "../fixtures/class-placement/modules/Reports/Application/Jobs/RenderReportJob";
import { SummariseReport } from "../fixtures/class-placement/modules/Reports/Application/Jobs/SummariseReportJob";
import { PruneSessionsJob } from "../fixtures/class-placement/shared/Application/Jobs/PruneSessionsJob";

/**
 * `ServiceContainer.placementOf()`: whether the container can find a
 * class again from its class key alone. A queue asks it of a job class,
 * and of a queued listener and the event it hears, before it stores the
 * key in a row for a worker to load, so the mistake is refused in the
 * code that made it rather than on the worker.
 *
 * The answer has to hold in development, where the container finds a
 * class through its scan, by name, and in a production build, where it
 * finds one only through the compiled class registry, by identity, since
 * a minifier renames classes and two can end up with one name. A build's
 * registry holds every class the scan saw exported, and nothing else, so
 * the registry used here is assembled from the same scan, each exported
 * class loaded by its key, as the emitted registry imports it.
 *
 * The fixture is a committed userland tree: one class for each export
 * shape the scan recognises, two names that two modules share, classes
 * with no export path, and one outside the directories the container
 * scans.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/class-placement", import.meta.url));

const JOBS = "modules/Reports/Application/Jobs";
const BILLING_JOBS = "modules/Billing/Application/Jobs";

const BUILD_REPORT_KEY = `${JOBS}/BuildReportJob.ts#BuildReportJob`;
const EXPORT_LIST_KEY = `${JOBS}/ExportListJob.ts#ExportListJob`;
const RENDER_REPORT_KEY = `${JOBS}/RenderReportJob.ts#RenderReportJob`;
const PURGE_REPORTS_KEY = `${JOBS}/PurgeReportsJob.ts#PurgeReportsJob`;
const SUMMARISE_REPORT_KEY = `${JOBS}/SummariseReportJob.ts#SummariseReportJob`;
const ARCHIVE_REPORT_KEY = `${JOBS}/ArchiveReportJob.ts#ArchiveReportJob`;
const DIGEST_REPORT_KEY = `${JOBS}/DigestReportJob.ts#DigestReportJob`;
const REPORTS_NOTIFY_KEY = `${JOBS}/NotifyJob.ts#NotifyJob`;
const BILLING_NOTIFY_KEY = `${BILLING_JOBS}/NotifyJob.ts#NotifyJob`;
const REPORTS_RECONCILE_KEY = `${JOBS}/ReconcileJob.ts#ReconcileJob`;
const BILLING_RECONCILE_KEY = `${BILLING_JOBS}/ReconcileJob.ts#ReconcileJob`;
const PRUNE_SESSIONS_KEY = "shared/Application/Jobs/PruneSessionsJob.ts#PruneSessionsJob";

/** A class the scan places, by the export shape that places it. */
const PLACED_CLASSES: readonly (readonly [string, ServiceConstructor, string])[] = [
    ["a class declared with export", BuildReportJob, BUILD_REPORT_KEY],
    ["a class exported by name after its declaration", ExportListJob, EXPORT_LIST_KEY],
    ["a class exported under another name", RenderReport, RENDER_REPORT_KEY],
    ["a class declared as the default export", PurgeReportsJob, PURGE_REPORTS_KEY],
    ["a class exported through a const holding it", SummariseReport, SUMMARISE_REPORT_KEY],
    ["an exported class under shared/", PruneSessionsJob, PRUNE_SESSIONS_KEY],
];

/** A class whose file gives it no export path, so a build never registers it. */
const UNEXPORTED_CLASSES: readonly (readonly [string, ServiceConstructor, string])[] = [
    ["a class declared without an export", archiveReportJobClass(), ARCHIVE_REPORT_KEY],
    ["a class whose only export is type-only", digestReportJobClass(), DIGEST_REPORT_KEY],
];

let artefacts: CompiledDependencyMapArtefacts;
let developmentContainer: ServiceContainer;
let buildRegistry: CompiledClassRegistry;

beforeAll(async () =>
{
    artefacts = await new DependencyMapCompiler().compile({ basePath: FIXTURE_ROOT, useCache: false });
    developmentContainer = containerOver(null);
    buildRegistry = await registryOfExportedClasses();
});

function containerOver(compiledClassRegistry: CompiledClassRegistry | null): ServiceContainer
{
    return new ServiceContainer({
        basePath: FIXTURE_ROOT,
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
        ...(compiledClassRegistry === null ? {} : { compiledClassRegistry: compiledClassRegistry }),
    });
}

/**
 * The registry a build emits for the fixture: every class the scan saw
 * exported, keyed both ways, loaded by its key through the development
 * loader, which reads the same export the emitted registry imports.
 */
async function registryOfExportedClasses(): Promise<CompiledClassRegistry>
{
    const entries: (readonly [string, ServiceConstructor])[] = [];

    for (const metadata of artefacts.dependencyMap.values())
    {
        if (metadata.exportKind !== ClassExportKind.NONE)
        {
            entries.push([metadata.classKey, await developmentContainer.loadConstructorByClassKey(metadata.classKey)]);
        }
    }

    return registryOf(entries);
}

function registryOf(entries: readonly (readonly [string, ServiceConstructor])[]): CompiledClassRegistry
{
    return {
        byClassKey: new Map(entries),
        byConstructor: new Map(entries.map(([classKey, constructor]) => [constructor, classKey])),
        moduleEntries: [],
    };
}

/**
 * A placement as one line: its outcome and the class key it names, or
 * the keys an ambiguous name could mean, sorted, so a case pins both the
 * outcome and which class it is about.
 */
function describePlacement(placement: ClassPlacement): string
{
    switch (placement.outcome)
    {
        case "placed":
        case "unexported":
            return `${placement.outcome} ${placement.metadata.classKey}`;
        case "ambiguous":
            return `ambiguous ${[...placement.candidateClassKeys].sort().join(" | ")}`;
        case "unscanned":
            return "unscanned";
    }
}

/** A class the scan never saw, named as the case needs, as a minifier or an anonymous expression names one. */
function classNamed(className: string): ServiceConstructor
{
    const namedClass = class
    {
        public describe(): string
        {
            return "outside the scan";
        }
    };

    Object.defineProperty(namedClass, "name", { value: className });

    return namedClass;
}

describe("ServiceContainer.placementOf()", () => {
    describe("in development, through the scan", () => {
        test.each([...PLACED_CLASSES])("%s is placed, under its own class key", (_label, placedClass, classKey) => {
            expect(describePlacement(developmentContainer.placementOf(placedClass))).toBe(`placed ${classKey}`);
        });

        test("a placement carries the container's own metadata for the key, the record a worker loads the class by", () => {
            const placement = developmentContainer.placementOf(BuildReportJob);

            expect(placement.outcome).toBe("placed");

            if (placement.outcome === "placed")
            {
                expect<ClassMetadata | null>(placement.metadata).toBe(developmentContainer.getClassMetadata(BUILD_REPORT_KEY));
                expect(placement.metadata.className).toBe("BuildReportJob");
            }
        });

        test.each([...UNEXPORTED_CLASSES])("%s is unexported, carrying the metadata that names it, since a build would not register it", (_label, unexportedClass, classKey) => {
            const placement = developmentContainer.placementOf(unexportedClass);

            expect(describePlacement(placement)).toBe(`unexported ${classKey}`);

            if (placement.outcome === "unexported")
            {
                expect(placement.metadata.exportKind).toBe(ClassExportKind.NONE);
            }
        });

        test.each([
            ["the Reports module's", ReportsNotifyJob],
            ["the Billing module's", BillingNotifyJob],
        ])("a name two exported classes share is ambiguous from %s class, naming both keys, since the development index finds a class by name", (_label, sharedNameClass) => {
            expect(describePlacement(developmentContainer.placementOf(sharedNameClass)))
                .toBe(`ambiguous ${BILLING_NOTIFY_KEY} | ${REPORTS_NOTIFY_KEY}`);
        });

        test.each([
            ["the exported", ReportsReconcileJob],
            ["the unexported", billingReconcileJobClass()],
        ])("a shared name is ambiguous though only one of its classes is exported, asked of %s one", (_label, sharedNameClass) => {
            // Ambiguity is judged before export: the name alone cannot
            // say which of the two classes a worker would load.
            expect(describePlacement(developmentContainer.placementOf(sharedNameClass)))
                .toBe(`ambiguous ${BILLING_RECONCILE_KEY} | ${REPORTS_RECONCILE_KEY}`);
        });

        test("an exported class outside modules/ and shared/ is unscanned: the container scans only those two directories", () => {
            expect(describePlacement(developmentContainer.placementOf(WarmCacheJob))).toBe("unscanned");
        });

        test("a class declared where nothing scans it, under a name no scanned class has, is unscanned", () => {
            class UnscannedLocalJob
            {
                public describe(): string
                {
                    return "local";
                }
            }

            expect(describePlacement(developmentContainer.placementOf(UnscannedLocalJob))).toBe("unscanned");
        });

        test.each(["", "__proto__", "constructor", "hasOwnProperty", "toString"])(
            "a class named %p is unscanned, never matched against the index's own members",
            (className) => {
                expect(describePlacement(developmentContainer.placementOf(classNamed(className)))).toBe("unscanned");
            }
        );
    });

    describe("in a production build, through the compiled class registry", () => {
        test("the build's registry holds every exported class the scan saw, and only those", () => {
            // Guards the cases below against a registry assembled wrongly:
            // nine exported classes, the three without an export path left out.
            expect([...buildRegistry.byClassKey.keys()].sort()).toEqual([
                BILLING_NOTIFY_KEY,
                BUILD_REPORT_KEY,
                EXPORT_LIST_KEY,
                REPORTS_NOTIFY_KEY,
                PURGE_REPORTS_KEY,
                REPORTS_RECONCILE_KEY,
                RENDER_REPORT_KEY,
                SUMMARISE_REPORT_KEY,
                PRUNE_SESSIONS_KEY,
            ].sort());
            expect(buildRegistry.byClassKey.get(BUILD_REPORT_KEY)).toBe(BuildReportJob);
        });

        test.each([...PLACED_CLASSES])("%s is placed by the build under the same key development placed it under", (_label, placedClass, classKey) => {
            const buildContainer = containerOver(buildRegistry);

            expect(describePlacement(buildContainer.placementOf(placedClass))).toBe(`placed ${classKey}`);
            expect(describePlacement(developmentContainer.placementOf(placedClass))).toBe(`placed ${classKey}`);
        });

        test.each([
            ["the Reports module's NotifyJob", ReportsNotifyJob, REPORTS_NOTIFY_KEY],
            ["the Billing module's NotifyJob", BillingNotifyJob, BILLING_NOTIFY_KEY],
            ["the exported ReconcileJob", ReportsReconcileJob, REPORTS_RECONCILE_KEY],
        ])("%s, a name another class shares, is placed under its own key: identity tells them apart where a name cannot", (_label, sharedNameClass, classKey) => {
            expect(describePlacement(containerOver(buildRegistry).placementOf(sharedNameClass))).toBe(`placed ${classKey}`);
        });

        test.each([
            ...UNEXPORTED_CLASSES,
            ["the unexported ReconcileJob, beside an exported one of its name", billingReconcileJobClass(), BILLING_RECONCILE_KEY],
        ])("%s is unscanned: the build never registered it", (_label, unexportedClass) => {
            expect(describePlacement(containerOver(buildRegistry).placementOf(unexportedClass))).toBe("unscanned");
        });

        test("a class named as a scanned class is, but never registered, is unscanned: a build never places a class by its name", () => {
            const buildContainer = containerOver(buildRegistry);

            expect(describePlacement(buildContainer.placementOf(classNamed("BuildReportJob")))).toBe("unscanned");
        });

        test("classes a minifier gave one name are each placed under the key the build registered them by", () => {
            const firstMinified = classNamed("a");
            const secondMinified = classNamed("a");
            const buildContainer = containerOver(registryOf([
                [BUILD_REPORT_KEY, firstMinified],
                [EXPORT_LIST_KEY, secondMinified],
            ]));

            expect(describePlacement(buildContainer.placementOf(firstMinified))).toBe(`placed ${BUILD_REPORT_KEY}`);
            expect(describePlacement(buildContainer.placementOf(secondMinified))).toBe(`placed ${EXPORT_LIST_KEY}`);
        });

        test("a registered class whose key the dependency map does not hold is unscanned, never placed without metadata", () => {
            const goneClass = classNamed("GoneJob");
            const buildContainer = containerOver(registryOf([["modules/Gone/GoneJob.ts#GoneJob", goneClass]]));

            expect(describePlacement(buildContainer.placementOf(goneClass))).toBe("unscanned");
        });

        test("a class outside the scanned directories is unscanned in a build too", () => {
            expect(describePlacement(containerOver(buildRegistry).placementOf(WarmCacheJob))).toBe("unscanned");
        });
    });
});
