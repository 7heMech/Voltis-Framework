import { afterEach, describe, expect, test } from "bun:test";

import { DevelopmentProcessEnvironment } from "#voltis/modules/Console/Development/DevelopmentProcessEnvironment";
import type { DevelopmentProcessEnvironmentOutcome } from "#voltis/modules/Console/Development/Types/DevelopmentProcessEnvironmentOutcome";
import type { EnvFileProbeOutcome } from "#voltis/modules/Console/Development/Types/EnvFileProbeOutcome";
import { ScriptedEnvFileProbe } from "#voltis/modules/Testing/Internal/Console/ScriptedEnvFileProbe";

/**
 * The environment `voltis dev` starts its server and Vite with. A server
 * handed a value `dev` read from `.env` as it started keeps that value
 * through every restart, so a change to `.env` never applies: these
 * cases pin that each variable the files set to the value `dev` holds is
 * left out, that a value set in the shell is kept so it still wins, that
 * the files are read again with a `NODE_ENV` only the shell set, as Bun
 * read them for `dev`, and that files which cannot be read leave `dev`'s
 * own environment as it is, with the reason.
 */

const APPLICATION_ROOT = "/apps/shop";
const TEST_VARIABLE_NAME = "__VOLTIS_DEV_PROCESS_ENVIRONMENT_TEST__";

afterEach(() =>
{
    delete Bun.env[TEST_VARIABLE_NAME];
});

function read(values: Readonly<Record<string, string>>): EnvFileProbeOutcome
{
    return { outcome: "read", values: new Map(Object.entries(values)) };
}

function environmentOf(outcome: DevelopmentProcessEnvironmentOutcome): Readonly<Record<string, string>>
{
    if (outcome.outcome !== "env-files-read")
    {
        throw new Error(`The env files were not read: ${outcome.reason}`);
    }

    return outcome.environment;
}

/**
 * A probe that answers as Bun does when `.env` sets `NODE_ENV=production`
 * and `.env.<mode>` files set `MODE_FILE`: the mode file read is the one
 * the handed `NODE_ENV` names, or `.env.development` with none, and a
 * handed `NODE_ENV` wins over the one in `.env`, so it is not reported.
 */
function probeWithModeFiles(): ScriptedEnvFileProbe
{
    return new ScriptedEnvFileProbe((probeEnvironment) =>
    {
        const handedMode = probeEnvironment["NODE_ENV"];

        return handedMode === undefined
            ? read({ NODE_ENV: "production", MODE_FILE: "development" })
            : read({ MODE_FILE: handedMode });
    });
}

describe("DevelopmentProcessEnvironment, leaving out the values dev holds from the env files", () =>
{
    test("each variable the files set to the value dev holds is left out, and every other variable is kept", async () =>
    {
        const environment = new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { PATH: "/usr/bin", HOME: "/home/dev", APP_NAME: "Shop", DATABASE_URL: "postgres://local/shop" },
            probe: ScriptedEnvFileProbe.readingValues({ APP_NAME: "Shop", DATABASE_URL: "postgres://local/shop" }),
        });

        expect(environmentOf(await environment.build())).toEqual({ PATH: "/usr/bin", HOME: "/home/dev" });
    });

    test("a variable set in the shell to a value of its own is kept, so it still wins over the files", async () =>
    {
        const environment = new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { APP_URL: "http://127.0.0.1:3000", APP_NAME: "Shop" },
            probe: ScriptedEnvFileProbe.readingValues({ APP_URL: "http://127.0.0.1:8080", APP_NAME: "Shop" }),
        });

        expect(environmentOf(await environment.build())).toEqual({ APP_URL: "http://127.0.0.1:3000" });
    });

    test("a variable the files set that dev does not hold is not added: each process reads the files for itself", async () =>
    {
        const environment = new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { PATH: "/usr/bin" },
            probe: ScriptedEnvFileProbe.readingValues({ ADDED_SINCE_DEV_STARTED: "new" }),
        });

        expect(environmentOf(await environment.build())).toEqual({ PATH: "/usr/bin" });
    });

    test("an empty value is compared like any other: left out when the files set it empty, kept when they set a value", async () =>
    {
        const environment = new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { MAIL_PASSWORD: "", MAIL_USERNAME: "" },
            probe: ScriptedEnvFileProbe.readingValues({ MAIL_PASSWORD: "", MAIL_USERNAME: "postmaster" }),
        });

        expect(environmentOf(await environment.build())).toEqual({ MAIL_USERNAME: "" });
    });

    test("a variable named __proto__ is kept as an own variable, and left out like any other when the files set it", async () =>
    {
        const ownEnvironment = Object.fromEntries([["__proto__", "from-shell"], ["PATH", "/usr/bin"]]);
        const kept = environmentOf(await new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: ownEnvironment,
            probe: ScriptedEnvFileProbe.readingValues({}),
        }).build());
        const leftOut = environmentOf(await new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: ownEnvironment,
            probe: new ScriptedEnvFileProbe(() => ({ outcome: "read", values: new Map([["__proto__", "from-shell"]]) })),
        }).build());

        expect(Object.getOwnPropertyDescriptor(kept, "__proto__")?.value).toBe("from-shell");
        expect(Object.getPrototypeOf(kept)).toBe(Object.prototype);
        expect(Object.hasOwn(leftOut, "__proto__")).toBe(false);
        expect(leftOut).toEqual({ PATH: "/usr/bin" });
    });

    test("the files are read in the application's root, with no variable handed in when dev holds no NODE_ENV", async () =>
    {
        const probe = ScriptedEnvFileProbe.readingValues({});

        await new DevelopmentProcessEnvironment({ applicationRoot: APPLICATION_ROOT, ownEnvironment: {}, probe: probe }).build();

        expect(probe.reads).toEqual([{ applicationRoot: APPLICATION_ROOT, probeEnvironment: {} }]);
    });

    test("left out, dev's own environment is read from the process", async () =>
    {
        Bun.env[TEST_VARIABLE_NAME] = "from-the-process";

        const outcome = await new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            probe: ScriptedEnvFileProbe.readingValues({}),
        }).build();

        expect(environmentOf(outcome)[TEST_VARIABLE_NAME]).toBe("from-the-process");
    });
});

describe("DevelopmentProcessEnvironment, and the NODE_ENV that picks the .env.<mode> files", () =>
{
    test("a NODE_ENV the files set is left out with the rest, and the files are read once", async () =>
    {
        const probe = probeWithModeFiles();
        const environment = new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { NODE_ENV: "production", MODE_FILE: "development", PATH: "/usr/bin" },
            probe: probe,
        });

        expect(environmentOf(await environment.build())).toEqual({ PATH: "/usr/bin" });
        expect(probe.reads).toHaveLength(1);
    });

    test("a NODE_ENV only the shell set has the files read again with it, as Bun read them for dev, and it is kept", async () =>
    {
        const probe = new ScriptedEnvFileProbe((probeEnvironment) =>
        {
            return probeEnvironment["NODE_ENV"] === undefined
                ? read({ MODE_FILE: "development" })
                : read({ MODE_FILE: probeEnvironment["NODE_ENV"] });
        });
        const environment = new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { NODE_ENV: "test", MODE_FILE: "test" },
            probe: probe,
        });

        expect(environmentOf(await environment.build())).toEqual({ NODE_ENV: "test" });
        expect(probe.reads.map((probeRead) => probeRead.probeEnvironment)).toEqual([{}, { NODE_ENV: "test" }]);
    });

    test("a NODE_ENV the shell set over the files' own is the one the files are read again with", async () =>
    {
        const probe = probeWithModeFiles();
        const environment = new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { NODE_ENV: "staging", MODE_FILE: "staging" },
            probe: probe,
        });

        expect(environmentOf(await environment.build())).toEqual({ NODE_ENV: "staging" });
        expect(probe.reads.map((probeRead) => probeRead.probeEnvironment)).toEqual([{}, { NODE_ENV: "staging" }]);
    });
});

describe("DevelopmentProcessEnvironment, when the env files cannot be read", () =>
{
    test("dev's own environment is used as it is, with the reason, and the files are not read again", async () =>
    {
        const probe = ScriptedEnvFileProbe.failingWith("Bun exited with code 1");
        const ownEnvironment = { NODE_ENV: "test", APP_NAME: "Shop" };

        const outcome = await new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: ownEnvironment,
            probe: probe,
        }).build();

        expect(outcome).toEqual({ outcome: "env-files-unread", environment: ownEnvironment, reason: "Bun exited with code 1" });
        expect(probe.reads).toHaveLength(1);
    });

    test("a second read, with the shell's NODE_ENV, that fails leaves dev's own environment as it is too", async () =>
    {
        const probe = new ScriptedEnvFileProbe((probeEnvironment) =>
        {
            return probeEnvironment["NODE_ENV"] === undefined
                ? read({ APP_NAME: "Shop" })
                : { outcome: "failed", reason: "Bun was ended by SIGTERM" };
        });

        const outcome = await new DevelopmentProcessEnvironment({
            applicationRoot: APPLICATION_ROOT,
            ownEnvironment: { NODE_ENV: "test", APP_NAME: "Shop" },
            probe: probe,
        }).build();

        expect(outcome).toEqual({
            outcome: "env-files-unread",
            environment: { NODE_ENV: "test", APP_NAME: "Shop" },
            reason: "Bun was ended by SIGTERM",
        });
    });
});
