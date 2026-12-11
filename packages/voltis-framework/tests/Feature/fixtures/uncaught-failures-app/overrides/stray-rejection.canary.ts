// Composed over `minimal-app` as `stray-rejection.canary.ts` (the base carries none).
import { test } from "bun:test";

import { App } from "#voltis/modules/System/main";

/**
 * Run by the uncaught-failure suite as a test file of its own, in a child
 * `bun test`, and expected to FAIL. It serves the application in-process,
 * which binds the framework's unhandled-rejection listener, and then
 * rejects a promise nothing awaits. The test runner must still fail the
 * test: a served application must never hide a stray rejection from a
 * suite. Named outside the `*.test.ts` pattern, so the feature tier's own
 * run never picks it up.
 */
test("a stray rejection while an application is served in-process", async () =>
{
    const application = new App({ basePath: import.meta.dir });

    await application.boot();
    application.run();

    void Promise.reject(new Error("canary: a rejection nothing awaits, inside a served application"));
    await Bun.sleep(50);
    await application.shutdown();
});
