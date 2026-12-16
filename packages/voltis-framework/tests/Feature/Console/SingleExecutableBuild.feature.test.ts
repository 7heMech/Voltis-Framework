import { describe, expect, test } from "bun:test";

import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

import { DetachedServerAppFixture } from "../Support/DetachedServerAppFixture";
import { DetachedServerReaper } from "../Support/DetachedServerReaper";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * `voltis build --compile` as a deploy uses it: a real build of an app
 * into one executable, and that executable run by itself, serving a
 * route. The executable still loads the app's `env.schema.ts` and
 * `config/*.ts` from disk as it boots, and it must be built so that it
 * can resolve what those files import, or it builds cleanly and then
 * fails to boot. Only running it shows that, so this file builds one
 * and asks it for a page. A real build and a real process take real
 * time, so the case is slow-gated.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

describe("voltis build --compile", () =>
{
    DetachedServerReaper.installTeardown();
    SubprocessApp.installTeardown();
    FeatureTestHarness.installIsolation();

    slowTest("the executable it writes boots by itself and answers a routed request", async () =>
    {
        const applicationRoot = await DetachedServerAppFixture.compose();

        await LiveApp.buildExecutable(applicationRoot);

        const app = await SubprocessApp.start(applicationRoot, {
            executable: LiveApp.EXECUTABLE_PATH,
            arguments: ["serve"],
            readiness: { kind: "status-file" },
            readyTimeoutMs: 30_000,
        });
        const response = await app.fetch("/hello");

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ message: "hello from the detached server" });
    }, 120_000);
});
