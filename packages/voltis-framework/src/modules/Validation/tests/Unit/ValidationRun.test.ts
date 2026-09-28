import { describe, expect, test } from "bun:test";

import { ValidationRun } from "@voltis/modules/Validation/ValidationRun";

/**
 * The state one validation run carries: the database checks already
 * started, so an identical check runs one query and every caller
 * shares its outcome. A key is a list of parts compared the way a
 * `Map` compares keys — objects by identity, strings by value — and a
 * check's key must never be confused with another's, whether it is a
 * prefix of it, an inherited property name, or a value that only looks
 * the same.
 */

type CountedCheck = {
    readonly runCheck: () => Promise<boolean>;
    callCount(): number;
};

function countedCheck(outcome: boolean | Error): CountedCheck
{
    let calls = 0;

    return {
        runCheck: async function (): Promise<boolean>
        {
            calls += 1;

            if (outcome instanceof Error)
            {
                throw outcome;
            }

            return outcome;
        },
        callCount: function (): number
        {
            return calls;
        },
    };
}

async function captureRejection(pending: Promise<unknown>): Promise<unknown>
{
    try
    {
        await pending;
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the shared check to reject, but it resolved");
}

describe("ValidationRun.shareDatabaseCheck()", () => {
    describe("an identical key runs its check once", () => {
        test("a second caller receives the SAME outcome promise, and the check ran once", async () => {
            const run = new ValidationRun();
            const check = countedCheck(true);
            const column = {};

            const first = run.shareDatabaseCheck(["unique", column, null, null, "a@example.com"], check.runCheck);
            const second = run.shareDatabaseCheck(["unique", column, null, null, "a@example.com"], check.runCheck);

            expect(second).toBe(first);
            expect(await first).toBe(true);
            expect(check.callCount()).toBe(1);
        });

        test("a caller arriving while the check is still in flight shares it instead of starting another", async () => {
            const run = new ValidationRun();
            let settleCheck: (rowExists: boolean) => void = () => {};
            let calls = 0;

            const runCheck = (): Promise<boolean> =>
            {
                calls += 1;

                return new Promise<boolean>((resolve) =>
                {
                    settleCheck = resolve;
                });
            };

            const first = run.shareDatabaseCheck(["exists", "column", 7], runCheck);
            const second = run.shareDatabaseCheck(["exists", "column", 7], runCheck);

            settleCheck(false);

            expect(await Promise.all([first, second])).toEqual([false, false]);
            expect(calls).toBe(1);
        });

        test("a check that fails fails every caller with the same error, and runs once", async () => {
            const run = new ValidationRun();
            const failure = new Error("the check's statement failed");
            const check = countedCheck(failure);

            const firstRejection = await captureRejection(run.shareDatabaseCheck(["unique", "column", "x"], check.runCheck));
            const secondRejection = await captureRejection(run.shareDatabaseCheck(["unique", "column", "x"], check.runCheck));

            expect(firstRejection).toBe(failure);
            expect(secondRejection).toBe(failure);
            expect(check.callCount()).toBe(1);
        });
    });

    describe("a key that differs in any part is another check", () => {
        test("each part is compared: kind, column, ignore value, where, and value", async () => {
            const run = new ValidationRun();
            const check = countedCheck(false);
            const column = {};
            const otherColumn = {};
            const where = {};
            const baseKey = ["unique", column, 1, where, "a@example.com"];

            await run.shareDatabaseCheck(baseKey, check.runCheck);
            await run.shareDatabaseCheck(["exists", column, 1, where, "a@example.com"], check.runCheck);
            await run.shareDatabaseCheck(["unique", otherColumn, 1, where, "a@example.com"], check.runCheck);
            await run.shareDatabaseCheck(["unique", column, 2, where, "a@example.com"], check.runCheck);
            await run.shareDatabaseCheck(["unique", column, 1, {}, "a@example.com"], check.runCheck);
            await run.shareDatabaseCheck(["unique", column, 1, where, "b@example.com"], check.runCheck);

            expect(check.callCount()).toBe(6);
        });

        test("objects compare by identity — two equal but separate objects are two checks", async () => {
            const run = new ValidationRun();
            const check = countedCheck(false);

            await run.shareDatabaseCheck(["unique", { alias: "users" }, "x"], check.runCheck);
            await run.shareDatabaseCheck(["unique", { alias: "users" }, "x"], check.runCheck);

            expect(check.callCount()).toBe(2);
        });

        test("a key that is a prefix of another is its own check — the shorter key never answers for the longer", async () => {
            const run = new ValidationRun();
            const shortCheck = countedCheck(true);
            const longCheck = countedCheck(false);

            const shortOutcome = await run.shareDatabaseCheck(["unique", "column"], shortCheck.runCheck);
            const longOutcome = await run.shareDatabaseCheck(["unique", "column", "value"], longCheck.runCheck);
            const shortAgain = await run.shareDatabaseCheck(["unique", "column"], shortCheck.runCheck);

            expect([shortOutcome, longOutcome, shortAgain]).toEqual([true, false, true]);
            expect(shortCheck.callCount()).toBe(1);
            expect(longCheck.callCount()).toBe(1);
        });

        test("null and undefined are different parts — an ignore of null is not an absent one", async () => {
            const run = new ValidationRun();
            const check = countedCheck(false);

            await run.shareDatabaseCheck(["unique", "column", null, "x"], check.runCheck);
            await run.shareDatabaseCheck(["unique", "column", undefined, "x"], check.runCheck);

            expect(check.callCount()).toBe(2);
        });

        test("a string and a number spelling the same digits are different values", async () => {
            const run = new ValidationRun();
            const check = countedCheck(false);

            await run.shareDatabaseCheck(["exists", "column", "7"], check.runCheck);
            await run.shareDatabaseCheck(["exists", "column", 7], check.runCheck);
            await run.shareDatabaseCheck(["exists", "column", 7n], check.runCheck);

            expect(check.callCount()).toBe(3);
        });
    });

    describe("key parts are plain values, never property lookups", () => {
        test("'__proto__' and 'constructor' are ordinary values: each runs its own check, and neither is found pre-answered", async () => {
            // A plain-object memo would find `constructor` on a fresh
            // object (Object.prototype.constructor) and treat the check
            // as already started; a Map has no inherited entries.
            const run = new ValidationRun();
            const protoCheck = countedCheck(true);
            const constructorCheck = countedCheck(false);

            expect(await run.shareDatabaseCheck(["unique", "column", "__proto__"], protoCheck.runCheck)).toBe(true);
            expect(await run.shareDatabaseCheck(["unique", "column", "constructor"], constructorCheck.runCheck)).toBe(false);
            expect(await run.shareDatabaseCheck(["unique", "column", "__proto__"], protoCheck.runCheck)).toBe(true);

            expect(protoCheck.callCount()).toBe(1);
            expect(constructorCheck.callCount()).toBe(1);
            expect(Object.getPrototypeOf({})).toBe(Object.prototype);
        });

        test("0 and -0 are one value, as the database compares them", async () => {
            const run = new ValidationRun();
            const check = countedCheck(true);

            await run.shareDatabaseCheck(["exists", "column", 0], check.runCheck);
            await run.shareDatabaseCheck(["exists", "column", -0], check.runCheck);

            expect(check.callCount()).toBe(1);
        });
    });

    describe("the memo lasts one run", () => {
        test("a second run starts every check again — runs never share outcomes", async () => {
            const check = countedCheck(true);
            const key = ["unique", "column", "a@example.com"];

            await new ValidationRun().shareDatabaseCheck(key, check.runCheck);
            await new ValidationRun().shareDatabaseCheck(key, check.runCheck);

            expect(check.callCount()).toBe(2);
        });
    });
});
