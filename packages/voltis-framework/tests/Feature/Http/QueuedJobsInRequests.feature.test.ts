import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Jobs queued from a request in a booted app, under the sync driver that
 * `minimal-app`'s `config/queue.ts` defaults to, through the real HTTP
 * kernel: a job runs inside the `queue()` call, in a request scope of its
 * own, and a job that fails comes back to the request as its own
 * exception, which the controller's exception handler answers. A queued
 * listener runs the same way inside the dispatch. The module tiers build
 * the queue, the kernel and the scopes by hand; only a booted app shows
 * the wiring between them.
 *
 * Where a push waits for a transaction's COMMIT, or is dropped by its
 * rollback, needs a database, which the feature tier does not have: that
 * is the queue's integration tier (`JobPlacement`) on the fake database,
 * and its live tier.
 */

type ErrandRecord = {
    readonly ranAs: string;
    readonly key: string;
    readonly scopeId: string;
    readonly detail: Readonly<Record<string, string | number>>;
};

type ErrandAnswer = { readonly requestScopeId: string; readonly records: readonly ErrandRecord[] };

const ERRAND_FILES: readonly string[] = [
    "modules/Errands/Application/Events/ErrandFiledEvent.ts",
    "modules/Errands/Application/Exceptions/ErrandRefusedException.ts",
    "modules/Errands/Application/Jobs/RefuseErrandJob.ts",
    "modules/Errands/Application/Jobs/RunErrandJob.ts",
    "modules/Errands/Application/Listeners/RecordErrandFiled.ts",
    "modules/Errands/Application/Services/ErrandScope.ts",
    "modules/Errands/Application/Services/ErrandWitness.ts",
    "modules/Errands/ErrandsModule.ts",
    "modules/Errands/Interface/Controllers/ErrandsController.ts",
    "modules/Errands/Interface/Controllers/Exceptions/ErrandsControllerExceptionHandler.ts",
    "modules/Errands/Interface/Routes/errands.routes.ts",
    "shared/Application/Events/ApplicationEvent.ts",
    "shared/Application/Jobs/Job.ts",
    "shared/Application/Listeners/Listener.ts",
];

/** `minimal-app` with the `Errands` module and the shared bases it extends. */
function composeErrandsApp(): Promise<string>
{
    return FeatureFixtureComposer.compose("minimal-app", Object.fromEntries(ERRAND_FILES.map((relativePath) => [
        relativePath,
        { copyFrom: FeatureFixtureComposer.overridePath("queued-jobs", relativePath) },
    ])));
}

/** Posts an errand's key to `path`, answered as its status and body. */
async function postErrand(featureApp: FeatureApp, path: string, key: string): Promise<{ readonly status: number; readonly body: unknown }>
{
    const response = await featureApp.fetch(path, {
        method: "POST",
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ key: key }),
    });

    return { status: response.status, body: await response.json() };
}

/** What was recorded for an errand, read by a request of its own. */
async function recordsFor(featureApp: FeatureApp, key: string): Promise<readonly ErrandRecord[]>
{
    const response = await featureApp.fetch(`/errands/${encodeURIComponent(key)}`, { headers: { "Accept": "application/json" } });

    expect(response.status).toBe(200);

    return (await response.json() as { readonly records: readonly ErrandRecord[] }).records;
}

describe("jobs queued from a request under the sync driver, through the HTTP kernel (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a controller's queue() runs the job before it returns, as the first attempt on the sync connection, in a request scope that is not the request's", async () => {
        const featureApp = await FeatureApp.serve(await composeErrandsApp());

        const { status, body } = await postErrand(featureApp, "/errands/run", "first");
        const answer = body as ErrandAnswer;

        // The record is read after queue() returned, so the job had run.
        expect(status).toBe(200);
        expect(answer.records).toHaveLength(1);

        const jobRecord = answer.records[0] as ErrandRecord;

        expect(jobRecord.ranAs).toBe("job");
        expect(jobRecord.scopeId).not.toBe(answer.requestScopeId);
        expect(jobRecord.detail).toMatchObject({ attempt: 1, connection: "sync", queue: "default" });
        expect(jobRecord.detail["jobId"]).toEqual(expect.any(String));
        expect(String(jobRecord.detail["jobId"]).length).toBeGreaterThan(0);
    });

    test("each request's job gets a scope and a job id of its own", async () => {
        const featureApp = await FeatureApp.serve(await composeErrandsApp());

        const first = (await postErrand(featureApp, "/errands/run", "first")).body as ErrandAnswer;
        const second = (await postErrand(featureApp, "/errands/run", "second")).body as ErrandAnswer;
        const firstJob = first.records[0] as ErrandRecord;
        const secondJob = second.records[0] as ErrandRecord;

        expect(secondJob.scopeId).not.toBe(firstJob.scopeId);
        expect(secondJob.detail["jobId"]).not.toBe(firstJob.detail["jobId"]);
        expect(secondJob.scopeId).not.toBe(second.requestScopeId);
    });

    test("a job that fails comes back to the request as its own exception, which the controller's exception handler answers, once its failed() hook has run", async () => {
        const featureApp = await FeatureApp.serve(await composeErrandsApp());

        const { status, body } = await postErrand(featureApp, "/errands/refuse", "refused");

        // A 409 is the controller's handler; the exception wrapped or
        // lost would answer 500 from the default handler.
        expect(status).toBe(409);
        expect(body).toEqual({ error: "errand_refused", key: "refused", message: "The errand 'refused' was refused." });

        const records = await recordsFor(featureApp, "refused");

        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({ ranAs: "failed-hook", detail: { errorName: "ErrandRefusedException" } });
    });

    test.each([
        ["the Queue facade", "/errands/run-through-facade", "through the facade"],
        ["the queue() helper", "/errands/run-through-helper", "through the helper"],
    ])("%s, from a route closure with no base class, queues on the booted app's queue, and the job runs before the response", async (_label, path, key) => {
        const featureApp = await FeatureApp.serve(await composeErrandsApp());

        const { status } = await postErrand(featureApp, path, key);

        expect(status).toBe(200);
        expect(await recordsFor(featureApp, key)).toEqual([
            expect.objectContaining({ ranAs: "job", key: key, detail: expect.objectContaining({ connection: "sync" }) }),
        ]);
    });

    test("a dispatch() reaching a queued listener runs it as a job of its own before the response, once, in a request scope that is not the request's", async () => {
        const featureApp = await FeatureApp.serve(await composeErrandsApp());

        const { status, body } = await postErrand(featureApp, "/errands/file", "filed");
        const answer = body as ErrandAnswer;

        expect(status).toBe(200);
        expect(answer.records).toHaveLength(1);
        expect(answer.records[0]).toMatchObject({ ranAs: "queued-listener", key: "filed" });
        expect((answer.records[0] as ErrandRecord).scopeId).not.toBe(answer.requestScopeId);
    });
});
