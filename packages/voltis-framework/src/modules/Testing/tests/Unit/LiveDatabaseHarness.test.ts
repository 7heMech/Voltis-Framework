import { describe, expect, test } from "bun:test";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";

/**
 * The harness behaviours that need NO server: the wrong-database
 * refusal (which must fire BEFORE any socket opens — the guard is what
 * makes the harness safe to point at shared infrastructure), the
 * inert-when-never-started `stop()` contract that live files lean on
 * from `afterAll`, and the fail-loud admin surface. Everything that
 * genuinely talks to PostgreSQL lives in the live tier's own
 * mechanics file.
 */

describe("LiveDatabaseHarness — the wrong-database guard", () => {
    test("start() refuses when the resolved target is not the guarded database — thrown by the static pre-connect check, so no socket is ever opened", async () => {
        // The harness's coordinates always target voltis_test, so
        // guarding a DIFFERENT name makes the static check the thing
        // that rejects — synchronously derived from config, before the
        // driver's connect is reached (which is why this case runs in
        // the default suite with no server available).
        const harness = new LiveDatabaseHarness({ guardedDatabaseName: "voltis_dev" });

        await expect(harness.start()).rejects.toThrow(
            "refuses to run against database 'voltis_test'"
        );
        await expect(harness.start()).rejects.toThrow("'voltis_dev'");
    });

    test("the guarded name defaults to the suite-owned voltis_test", () => {
        expect(LiveDatabaseHarness.DATABASE_NAME).toBe("voltis_test");
    });
});

describe("LiveDatabaseHarness — lifecycle without a start", () => {
    test("stop() before start() is a guaranteed no-op — live files call it unconditionally from afterAll while the gate is closed", async () => {
        const harness = new LiveDatabaseHarness();

        await harness.stop();
        // A second call stays a no-op too — stop() is safe to repeat.
        await harness.stop();
    });

    test("using the admin surface before start() fails loud naming the missing call — never a silent undefined traversal", async () => {
        const harness = new LiveDatabaseHarness();

        await expect(harness.adminExecute("select 1")).rejects.toThrow("call start() before using the harness");
        await expect(harness.adminExecuteRaw("select 1")).rejects.toThrow("call start() before using the harness");
        await expect(harness.resetDatabase()).rejects.toThrow("call start() before using the harness");
    });
});
