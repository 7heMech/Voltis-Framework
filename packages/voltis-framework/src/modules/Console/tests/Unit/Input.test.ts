import { describe, expect, test } from "bun:test";

import { Input } from "#voltis/modules/Console/Input/Input";
import type { ParsedArgumentValues } from "#voltis/modules/Console/Parsing/ParsedArgumentValues";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { CommandValidation } from "#voltis/modules/Console/Validation/CommandValidation";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { v } from "#voltis/modules/Validation/Helpers/v";

/**
 * The typed read surface over a command's parsed argv. `Input` never
 * re-parses anything — the parser has already shaped every value to
 * its declared kind — so these tests construct the parsed record
 * directly and pin the accessor, snapshot, and validation-memo
 * contracts on top of it.
 */

function createSignature()
{
    return defineSignature("email:send")
        .argument("user", { description: "The user id" })
        .option("queue", { default: "default" })
        .option("retries")
        .flag("force");
}

function createInput(values: ParsedArgumentValues)
{
    return new Input({ signature: createSignature(), values: values });
}

/**
 * Counting validation double for the memoisation tests. The counters
 * are static because `input.validate()` constructs the instance
 * itself; consume-style reads keep each test independent of ordering.
 */
class CountingSendValidation extends CommandValidation
{
    private static prepareCallCount: number = 0;

    public static consumePrepareCallCount(): number
    {
        const count = CountingSendValidation.prepareCallCount;
        CountingSendValidation.prepareCallCount = 0;
        return count;
    }

    public override schema()
    {
        return v.schema({
            user:    v.string().required(),
            retries: v.number().required(),
            force:   v.boolean().required(),
        });
    }

    public override async prepare(rawData: unknown): Promise<unknown>
    {
        CountingSendValidation.prepareCallCount += 1;
        return rawData;
    }
}

/** A second, deliberately different validation class for the memo-key tests. */
class UserOnlyValidation extends CommandValidation
{
    private static prepareCallCount: number = 0;

    public static consumePrepareCallCount(): number
    {
        const count = UserOnlyValidation.prepareCallCount;
        UserOnlyValidation.prepareCallCount = 0;
        return count;
    }

    public override schema()
    {
        return v.schema({
            user: v.string().required(),
        });
    }

    public override async prepare(rawData: unknown): Promise<unknown>
    {
        UserOnlyValidation.prepareCallCount += 1;
        return rawData;
    }
}

describe("Input", () => {
    describe("argument() and option() — typed reads of declared fields", () => {
        test("argument() returns the parsed value for a declared argument", () => {
            const input = createInput({ user: "42", queue: "priority", force: true });

            expect(input.argument("user")).toBe("42");
        });

        test("option() returns the parsed value for a declared valued option", () => {
            const input = createInput({ user: "42", queue: "priority", force: true });

            expect(input.option("queue")).toBe("priority");
        });

        test("option() returns the parsed boolean for a declared flag", () => {
            const input = createInput({ user: "42", queue: "default", force: true });

            expect(input.option("force")).toBe(true);
        });

        test("an optional option omitted from the parse reads as undefined rather than throwing", () => {
            const input = createInput({ user: "42", queue: "default", force: false });

            expect(input.option("retries")).toBeUndefined();
        });
    });

    describe("arguments() and options() — bulk views split by declaration kind", () => {
        test("arguments() contains exactly the declared argument fields — option values are excluded", () => {
            const input = createInput({ user: "42", queue: "priority", retries: "3", force: true });

            const argumentsView = input.arguments();

            expect(argumentsView).toEqual({ user: "42" });
            expect(Object.keys(argumentsView)).toEqual(["user"]);
        });

        test("options() contains exactly the declared option fields — argument values are excluded", () => {
            const input = createInput({ user: "42", queue: "priority", retries: "3", force: true });

            const optionsView = input.options();

            expect(optionsView).toEqual({ queue: "priority", retries: "3", force: true });
            expect(Object.keys(optionsView).sort()).toEqual(["force", "queue", "retries"]);
        });

        test("a declared option missing from the parsed record still appears in options() as a present key holding undefined", () => {
            const input = createInput({ user: "42", queue: "default", force: false });

            const optionsView = input.options();

            expect(Object.hasOwn(optionsView, "retries")).toBe(true);
            expect(optionsView.retries).toBeUndefined();
        });

        test("each bulk view call returns a fresh snapshot — mutating one snapshot never leaks into later reads", () => {
            const input = createInput({ user: "42", queue: "priority", force: true });

            const firstView = input.arguments();
            const secondView = input.arguments();

            expect(secondView).not.toBe(firstView);

            // The Readonly return type blocks this at compile time; the
            // cast simulates a hostile runtime write to prove the view
            // is a snapshot, not a window onto Input's internal record.
            (firstView as Record<string, unknown>).user = "tampered";

            expect(input.argument("user")).toBe("42");
            expect(input.arguments()).toEqual({ user: "42" });
        });
    });

    describe("raw() — the unfiltered parsed record", () => {
        test("returns the exact record the Input was constructed with, by identity", () => {
            const values: ParsedArgumentValues = { user: "42", queue: "default", force: true };
            const input = createInput(values);

            expect(input.raw()).toBe(values);
        });

        test("keeps keys the bulk views filter out — raw() is the feed for CommandValidation, not a declared-field view", () => {
            const input = createInput({ user: "42", queue: "default", force: true, stray: "value" });

            expect(input.raw().stray).toBe("value");
            expect(Object.hasOwn(input.arguments(), "stray")).toBe(false);
            expect(Object.hasOwn(input.options(), "stray")).toBe(false);
        });
    });

    describe("reads of undeclared names", () => {
        test("an argument name absent from both the signature and the parsed record reads as undefined without throwing", () => {
            // Widening to the default Input generic simulates a caller
            // that has lost the signature's phantom types (e.g. framework
            // plumbing over AnyCommandSignature).
            const input = createInput({ user: "42", queue: "default", force: false }) as Input;

            expect(input.argument("ghost")).toBeUndefined();
            expect(input.option("ghost")).toBeUndefined();
        });
    });

    describe("validate() — typed validation with a memoised run per class", () => {
        test("returns the typed payload with argv strings coerced per the validation schema", async () => {
            const input = createInput({ user: "luke", retries: "3", force: true });

            const data = await input.validate(CountingSendValidation);

            CountingSendValidation.consumePrepareCallCount();
            expect(data).toEqual({ user: "luke", retries: 3, force: true });
        });

        test("validating the same class twice performs one validation run and resolves to the same payload object", async () => {
            const input = createInput({ user: "luke", retries: "3", force: true });

            const firstRun = await input.validate(CountingSendValidation);
            const secondRun = await input.validate(CountingSendValidation);

            expect(secondRun).toBe(firstRun);
            expect(CountingSendValidation.consumePrepareCallCount()).toBe(1);
        });

        test("a failing validation rejects with ValidationException carrying field errors keyed by field name — the number type check fires for a non-numeric string", async () => {
            const input = createInput({ user: "luke", retries: "abc", force: true });

            let caught: unknown = null;

            try
            {
                await input.validate(CountingSendValidation);
            }
            catch (thrown)
            {
                caught = thrown;
            }

            CountingSendValidation.consumePrepareCallCount();
            expect(caught).toBeInstanceOf(ValidationException);

            const exception = caught as ValidationException;
            expect(exception.errors.retries?.[0]).toBe("The retries field must be a number.");
        });

        test("a failed run is memoised too — validating the same class again replays the same rejection instead of re-validating", async () => {
            const input = createInput({ user: "luke", retries: "abc", force: true });

            const firstRejection = await input.validate(CountingSendValidation).then(
                () => null,
                (thrown: unknown) => thrown
            );
            const secondRejection = await input.validate(CountingSendValidation).then(
                () => null,
                (thrown: unknown) => thrown
            );

            expect(firstRejection).toBeInstanceOf(ValidationException);
            expect(secondRejection).toBe(firstRejection);
            expect(CountingSendValidation.consumePrepareCallCount()).toBe(1);
        });

        test("a different validation class gets its own run — the memo never hands one class another class's result", async () => {
            const input = createInput({ user: "luke", retries: "3", force: true });

            const sendData = await input.validate(CountingSendValidation);
            const userData = await input.validate(UserOnlyValidation);

            expect(sendData).toEqual({ user: "luke", retries: 3, force: true });
            expect(userData).toEqual({ user: "luke" });
            expect(userData).not.toBe(sendData as unknown);
            expect(UserOnlyValidation.consumePrepareCallCount()).toBe(1);

            CountingSendValidation.consumePrepareCallCount();
        });
    });
});
