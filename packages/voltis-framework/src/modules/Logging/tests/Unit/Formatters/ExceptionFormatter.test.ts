import { describe, expect, test } from "bun:test";

import { ExceptionFormatter } from "@voltis/modules/Logging/Formatters/ExceptionFormatter";

describe("ExceptionFormatter", () => {
    describe("toSerialisableObject", () => {
        test("returns a structured object with name, message, and a string-array stack", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const error = new Error("payment declined");

            const serialised = exceptionFormatter.toSerialisableObject(error);

            expect(serialised.name).toBe("Error");
            expect(serialised.message).toBe("payment declined");
            expect(Array.isArray(serialised.stack)).toBe(true);
            // Each frame is a non-empty string with no leading "at " — the
            // formatter normalises that prefix away so downstream tooling can
            // index frames directly.
            for (const frame of serialised.stack)
            {
                expect(frame.length).toBeGreaterThan(0);
                expect(frame.startsWith("at ")).toBe(false);
            }
        });

        test("preserves the subclass name (e.g. TypeError)", () => {
            // Classifying error types is one of the main reasons we serialise
            // structurally rather than stringifying the error.
            const exceptionFormatter = new ExceptionFormatter();
            const error = new TypeError("not a function");

            const serialised = exceptionFormatter.toSerialisableObject(error);

            expect(serialised.name).toBe("TypeError");
        });

        test("walks the cause chain recursively into a nested 'cause' field", () => {
            // Wrapped errors are common in domain code (`throw new
            // PaymentError(..., { cause: gatewayError })`). Every layer of
            // context should be retained in the serialised form.
            const exceptionFormatter = new ExceptionFormatter();
            const rootCause = new Error("Stripe timeout");
            const wrapped = new Error("Charge failed", { cause: rootCause });

            const serialised = exceptionFormatter.toSerialisableObject(wrapped);

            expect(serialised.cause).toBeDefined();
            expect(serialised.cause?.name).toBe("Error");
            expect(serialised.cause?.message).toBe("Stripe timeout");
        });

        test("omits the 'cause' field entirely when the error has no cause", () => {
            // Keeping the JSON output free of `"cause": undefined` is part of
            // the on-disk shape contract — log aggregators react to schema
            // changes across records.
            const exceptionFormatter = new ExceptionFormatter();
            const error = new Error("standalone");

            const serialised = exceptionFormatter.toSerialisableObject(error);

            expect("cause" in serialised).toBe(false);
        });

        test("treats a non-Error throwable as a 'NonErrorThrown' record with the value coerced to a string", () => {
            // `throw 'some string'` and `throw 42` are valid in JS. The
            // formatter records something useful instead of crashing.
            const exceptionFormatter = new ExceptionFormatter();

            const stringThrown = exceptionFormatter.toSerialisableObject("plain string");
            expect(stringThrown.name).toBe("NonErrorThrown");
            expect(stringThrown.message).toBe("plain string");
            expect(stringThrown.stack).toEqual([]);

            const numberThrown = exceptionFormatter.toSerialisableObject(42);
            expect(numberThrown.name).toBe("NonErrorThrown");
            expect(numberThrown.message).toBe("42");

            const objectThrown = exceptionFormatter.toSerialisableObject({ code: "E_FOO" });
            expect(objectThrown.name).toBe("NonErrorThrown");
            expect(objectThrown.message).toBe(`{"code":"E_FOO"}`);
        });
    });

    describe("circular cause chain handling", () => {
        test("replaces a self-referencing cause with a CircularCause sentinel instead of throwing", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const err = new Error("self-caused");
            (err as unknown as Record<string, unknown>)["cause"] = err;

            expect(() => exceptionFormatter.toSerialisableObject(err)).not.toThrow();

            const serialised = exceptionFormatter.toSerialisableObject(err);
            expect(serialised.message).toBe("self-caused");
            expect(serialised.cause?.name).toBe("CircularCause");
            expect(serialised.cause?.message).toContain("[Circular");
        });

        test("replaces a two-hop circular cause chain with a CircularCause sentinel", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const errA = new Error("A");
            const errB = new Error("B", { cause: errA });
            (errA as unknown as Record<string, unknown>)["cause"] = errB;

            expect(() => exceptionFormatter.toSerialisableObject(errA)).not.toThrow();

            const serialised = exceptionFormatter.toSerialisableObject(errA);
            expect(serialised.message).toBe("A");
            expect(serialised.cause?.message).toBe("B");
            expect(serialised.cause?.cause?.name).toBe("CircularCause");
        });

        test("toMultilineString does not throw on a circular cause chain", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const err = new Error("loop");
            (err as unknown as Record<string, unknown>)["cause"] = err;

            expect(() => exceptionFormatter.toMultilineString(err)).not.toThrow();

            const rendered = exceptionFormatter.toMultilineString(err);
            expect(rendered).toContain("CircularCause");
        });
    });

    describe("toMultilineString", () => {
        test("renders the header line followed by indented stack frames", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const error = new Error("display me");

            const rendered = exceptionFormatter.toMultilineString(error, "    ");

            const lines = rendered.split("\n");
            expect(lines[0]).toBe("Error: display me");
            // Every subsequent line must start with the supplied indent +
            // "at " (matching the V8 convention).
            for (const stackLine of lines.slice(1))
            {
                expect(stackLine.startsWith("    at ")).toBe(true);
            }
        });

        test("renders 'Caused by:' between layers when there is a cause chain", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const rootCause = new Error("network down");
            const wrapped = new Error("payment failed", { cause: rootCause });

            const rendered = exceptionFormatter.toMultilineString(wrapped);

            expect(rendered).toContain("Error: payment failed");
            expect(rendered).toContain("Caused by:");
            expect(rendered).toContain("Error: network down");
        });
    });
});
