import { describe, expect, spyOn, test } from "bun:test";
import { resetGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { FeatureApp } from "./FeatureApp";
import { FeatureTestHarness } from "./FeatureTestHarness";

describe("FeatureApp.shutdownAll resilience", () => {
    FeatureTestHarness.installIsolation();

    test("tears down every tracked app even when one app's teardown fails, then rethrows the failure", async () => {
        const failing = await FeatureApp.serve("minimal-app");
        const healthy = await FeatureApp.serve("minimal-app");

        // Force one app's teardown to reject without actually stopping its
        // server (the real teardown runs in the finally below).
        const failingShutdownSpy = spyOn(failing.app, "shutdown").mockRejectedValue(
            new Error("teardown boom")
        );
        // Spy the healthy app's teardown but let it run for real (call-through).
        const healthyShutdownSpy = spyOn(healthy.app, "shutdown");

        try
        {
            // allSettled, not a sequential loop: the failing app must not abort
            // the run, so the healthy app is still torn down — and the collected
            // failure is rethrown rather than swallowed.
            await expect(FeatureApp.shutdownAll()).rejects.toBeInstanceOf(AggregateError);
            expect(healthyShutdownSpy).toHaveBeenCalledTimes(1);
        }
        finally
        {
            // The failing app's server never stopped (its teardown was mocked),
            // and the healthy app's real teardown closed the global logger — give
            // it a fresh one, then really tear the failing app down so its port
            // and storage do not leak past this test.
            failingShutdownSpy.mockRestore();
            resetGlobalLogger();
            ensureTestLoggerBootstrapped();
            await failing.shutdown();
        }
    });
});
