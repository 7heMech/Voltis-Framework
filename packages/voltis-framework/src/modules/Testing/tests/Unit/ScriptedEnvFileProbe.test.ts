import { describe, expect, test } from "bun:test";

import { ScriptedEnvFileProbe } from "#voltis/modules/Testing/Internal/Console/ScriptedEnvFileProbe";

/**
 * The suites of `voltis dev`'s environment builder and supervisor read
 * the env files through this probe, which starts no Bun. A probe that
 * lost a read, or recorded the environment it was handed by reference,
 * would let a case about "the files are read once" or "read again with
 * the shell's NODE_ENV" pass when they were not.
 */
describe("ScriptedEnvFileProbe", () =>
{
    test("readingValues() answers every read with the values given, and records each read with its folder and environment", async () =>
    {
        const probe = ScriptedEnvFileProbe.readingValues({ APP_NAME: "from-file" });
        const handedIn: Record<string, string> = { NODE_ENV: "production" };

        const first = await probe.read("/app", {});
        const second = await probe.read("/app", handedIn);

        handedIn["NODE_ENV"] = "test";

        expect(first).toEqual({ outcome: "read", values: new Map([["APP_NAME", "from-file"]]) });
        expect(second).toEqual(first);
        expect(probe.reads).toEqual([
            { applicationRoot: "/app", probeEnvironment: {} },
            { applicationRoot: "/app", probeEnvironment: { NODE_ENV: "production" } },
        ]);
    });

    test("failingWith() fails every read with the reason given", async () =>
    {
        const probe = ScriptedEnvFileProbe.failingWith("Bun exited with code 1");

        expect(await probe.read("/app", {})).toEqual({ outcome: "failed", reason: "Bun exited with code 1" });
        expect(probe.reads).toHaveLength(1);
    });

    test("a probe built with its own answer is handed the environment of each read, so it can answer by NODE_ENV", async () =>
    {
        const probe = new ScriptedEnvFileProbe((probeEnvironment) =>
        {
            return { outcome: "read", values: new Map([["MODE_SEEN", probeEnvironment["NODE_ENV"] ?? "none"]]) };
        });

        expect(await probe.read("/app", {})).toEqual({ outcome: "read", values: new Map([["MODE_SEEN", "none"]]) });
        expect(await probe.read("/app", { NODE_ENV: "test" })).toEqual({ outcome: "read", values: new Map([["MODE_SEEN", "test"]]) });
    });
});
