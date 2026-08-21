import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    keepLiveDatabaseState,
    liveDatabaseTestsEnabled,
} from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";

/**
 * The live-tier gates read their env vars with the same strictness as
 * the slow-test gate: EXACTLY the string "true" opens a gate, and
 * every other value — including truthy-looking ones — leaves it
 * closed. That strictness is load-bearing: a closed gate is what keeps
 * `Database/tests/Live/` inert (zero sockets) under `test:all` and CI,
 * so an accidentally-open gate is the failure mode these cases guard.
 */

const LIVE_VARIABLE = "VOLTIS_TEST_DATABASE_LIVE";
const KEEP_VARIABLE = "VOLTIS_TEST_DATABASE_KEEP";

let savedLiveValue: string | undefined;
let savedKeepValue: string | undefined;

function setEnvironmentValue(variableName: string, value: string | undefined): void
{
    if (value === undefined)
    {
        delete process.env[variableName];
        return;
    }

    process.env[variableName] = value;
}

beforeEach(() => {
    savedLiveValue = process.env[LIVE_VARIABLE];
    savedKeepValue = process.env[KEEP_VARIABLE];
});

afterEach(() => {
    setEnvironmentValue(LIVE_VARIABLE, savedLiveValue);
    setEnvironmentValue(KEEP_VARIABLE, savedKeepValue);
});

describe("liveDatabaseTestsEnabled", () => {
    test("opens only for the exact string 'true'", () => {
        setEnvironmentValue(LIVE_VARIABLE, "true");

        expect(liveDatabaseTestsEnabled()).toBe(true);
    });

    test("stays closed when the variable is unset", () => {
        setEnvironmentValue(LIVE_VARIABLE, undefined);

        expect(liveDatabaseTestsEnabled()).toBe(false);
    });

    test("stays closed for truthy-looking values that are not the exact string — 'TRUE', '1', 'yes', and empty", () => {
        for (const nonOpeningValue of ["TRUE", "True", "1", "yes", "", " true"])
        {
            setEnvironmentValue(LIVE_VARIABLE, nonOpeningValue);

            expect(liveDatabaseTestsEnabled()).toBe(false);
        }
    });
});

describe("keepLiveDatabaseState", () => {
    test("keeps only for the exact string 'true'", () => {
        setEnvironmentValue(KEEP_VARIABLE, "true");

        expect(keepLiveDatabaseState()).toBe(true);
    });

    test("defaults to cleanup when the variable is unset", () => {
        setEnvironmentValue(KEEP_VARIABLE, undefined);

        expect(keepLiveDatabaseState()).toBe(false);
    });

    test("defaults to cleanup for truthy-looking values that are not the exact string", () => {
        for (const nonKeepingValue of ["TRUE", "1", "keep", ""])
        {
            setEnvironmentValue(KEEP_VARIABLE, nonKeepingValue);

            expect(keepLiveDatabaseState()).toBe(false);
        }
    });

    test("the two gates read independent variables — opening one never opens the other", () => {
        setEnvironmentValue(LIVE_VARIABLE, "true");
        setEnvironmentValue(KEEP_VARIABLE, undefined);

        expect(liveDatabaseTestsEnabled()).toBe(true);
        expect(keepLiveDatabaseState()).toBe(false);

        setEnvironmentValue(LIVE_VARIABLE, undefined);
        setEnvironmentValue(KEEP_VARIABLE, "true");

        expect(liveDatabaseTestsEnabled()).toBe(false);
        expect(keepLiveDatabaseState()).toBe(true);
    });
});
