import { describe, expect, test } from "bun:test";

import { ExceptionFormatter } from "@voltis/modules/Logging/Formatters/ExceptionFormatter";

/**
 * How an error becomes the structured object the JSON formatter writes and
 * the multi-line text the pretty formatter writes. Error messages often hold
 * input from outside the process, so this file pins that a message spanning
 * several lines never leaks into the stack frames, whatever the error's name
 * and message were when its stack was read, and that the text form escapes
 * every name, message and frame while the structured form keeps them as
 * they are, for the JSON formatter to escape.
 */

const ESCAPE = String.fromCharCode(0x1B);
const RIGHT_TO_LEFT_OVERRIDE = String.fromCharCode(0x202E);

/** A message whose later lines would pass for stack frames if they leaked. */
const MULTI_LINE_MESSAGE = "declined\n    at forged (evil.ts:1:1)\nFORGED FRAME";

/** An error class that names itself in its constructor, as the framework's own errors do. */
class NamedInConstructorError extends Error
{
    public constructor(message: string)
    {
        super(message);
        this.name = "NamedInConstructorError";
    }
}

function expectOnlyRealFrames(stackFrames: readonly string[]): void
{
    expect(stackFrames.length).toBeGreaterThan(0);
    expect(stackFrames.some((frame) => frame.includes("forged") || frame.includes("FORGED"))).toBe(false);
    expect(stackFrames.some((frame) => frame.includes("ExceptionFormatter.test.ts"))).toBe(true);
}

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

    describe("stack frames of an error whose message spans several lines", () => {
        test("a plain Error: the whole message is removed with the header", () => {
            const serialised = new ExceptionFormatter().toSerialisableObject(new Error(MULTI_LINE_MESSAGE));

            expectOnlyRealFrames(serialised.stack);
            expect(serialised.message).toBe(MULTI_LINE_MESSAGE);
        });

        test("an error class that sets its name in its constructor", () => {
            const serialised = new ExceptionFormatter().toSerialisableObject(new NamedInConstructorError(MULTI_LINE_MESSAGE));

            expectOnlyRealFrames(serialised.stack);
            expect(serialised.name).toBe("NamedInConstructorError");
        });

        test("an error renamed after construction, before its stack was read", () => {
            const error = Object.assign(new Error(MULTI_LINE_MESSAGE), { name: "RenamedError" });

            expectOnlyRealFrames(new ExceptionFormatter().toSerialisableObject(error).stack);
        });

        test("an error whose message changed after its stack was read: only the run of frames ending the stack is kept", () => {
            // The stack's header still holds the old, multi-line message, so
            // it no longer matches the error's name and message. Its line
            // shaped like a frame is followed by a line that is not one, so
            // it is not part of the run of frames that ends the stack.
            const error = new Error(MULTI_LINE_MESSAGE);
            expect(error.stack).toContain("FORGED FRAME");
            error.message = "a different message";

            expectOnlyRealFrames(new ExceptionFormatter().toSerialisableObject(error).stack);
        });

        test("an error with an empty message, whose header is its name alone", () => {
            expectOnlyRealFrames(new ExceptionFormatter().toSerialisableObject(new Error("")).stack);
        });

        test("a stack that is only the header gives no frames", () => {
            const error = new Error("declined");
            error.stack = "Error: declined";

            expect(new ExceptionFormatter().toSerialisableObject(error).stack).toEqual([]);
        });

        test("a stack with a trailing line break still gives its frames when it does not begin with the header", () => {
            const error = new Error("declined");
            error.stack = "SomethingElse: unrelated\n    at first (a.ts:1:1)\n    at second (b.ts:2:2)\n";

            expect(new ExceptionFormatter().toSerialisableObject(error).stack).toEqual([
                "first (a.ts:1:1)",
                "second (b.ts:2:2)",
            ]);
        });

        test("a stack with no frame line that does not begin with the header gives no frames", () => {
            const error = new Error("declined");
            error.stack = "SomethingElse: unrelated\nnot a frame";

            expect(new ExceptionFormatter().toSerialisableObject(error).stack).toEqual([]);
        });
    });

    describe("values that are not strings", () => {
        test("writes undefined, a symbol and a function thrown as a cause by name, as the logs write any value", () => {
            const exceptionFormatter = new ExceptionFormatter();

            expect(exceptionFormatter.toSerialisableObject(undefined).message).toBe("[undefined]");
            expect(exceptionFormatter.toSerialisableObject(Symbol("token")).message).toBe("Symbol(token)");

            const withFunctionCause = new Error("outer", { cause: function retryPayment() { return 1; } });
            expect(exceptionFormatter.toSerialisableObject(withFunctionCause).cause?.message).toBe("[Function: retryPayment]");
            expect(exceptionFormatter.toMultilineString(withFunctionCause)).toContain("NonErrorThrown: [Function: retryPayment]");
        });

        test("coerces an error's name and message to strings when code has assigned other values", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const error = new Error("declined");
            (error as unknown as { name: unknown; message: unknown }).name = 7;
            (error as unknown as { name: unknown; message: unknown }).message = 42;

            const serialised = exceptionFormatter.toSerialisableObject(error);

            expect(serialised.name).toBe("7");
            expect(serialised.message).toBe("42");
            expect(exceptionFormatter.toMultilineString(error).split("\n")[0]).toBe("7: 42");
        });
    });

    describe("escaping", () => {
        test("toMultilineString escapes a line break and an ANSI escape in the message, keeping one header line", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const error = new Error(`declined\nforged line${ESCAPE}[2K`);
            const frameCount = exceptionFormatter.toSerialisableObject(error).stack.length;

            const rendered = exceptionFormatter.toMultilineString(error, "    ");

            expect(rendered.split("\n")[0]).toBe("Error: declined\\nforged line\\x1b[2K");
            expect(rendered.split("\n")).toHaveLength(1 + frameCount);
            expect(rendered).not.toContain(ESCAPE);
        });

        test("toMultilineString escapes the name and every cause's name and message", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const rootCause = Object.assign(new Error(`root${RIGHT_TO_LEFT_OVERRIDE}cause`), { name: `Root\nError` });
            const wrapped = new Error("outer", { cause: rootCause });

            const rendered = exceptionFormatter.toMultilineString(wrapped);

            expect(rendered).toContain("Root\\nError: root\\u202ecause");
            expect(rendered).not.toContain(RIGHT_TO_LEFT_OVERRIDE);
        });

        test("toMultilineString escapes each stack frame, so a frame cannot carry a terminal control", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const error = new Error("declined");
            error.stack = `Error: declined\n    at forged${ESCAPE}[2K (a.ts:1:1)\n    at handler${RIGHT_TO_LEFT_OVERRIDE} (b.ts:2:2)`;

            const rendered = exceptionFormatter.toMultilineString(error, "    ");

            expect(rendered.split("\n")).toEqual([
                "Error: declined",
                "    at forged\\x1b[2K (a.ts:1:1)",
                "    at handler\\u202e (b.ts:2:2)",
            ]);
        });

        test("toSerialisableObject keeps the name and message as they are, for the JSON formatter to escape", () => {
            const message = `declined\nforged line${ESCAPE}[2K${RIGHT_TO_LEFT_OVERRIDE}`;

            const serialised = new ExceptionFormatter().toSerialisableObject(new Error(message));

            expect(serialised.message).toBe(message);
        });
    });

    describe("log details and gathered errors in the text form", () => {
        test("toMultilineString writes an error's log details on the line below its header, each value escaped", () => {
            const exceptionFormatter = new ExceptionFormatter();
            const error = Object.assign(new Error("refused"), { code: "ECONNREFUSED", note: `two\nlines${ESCAPE}[2K` });

            const lines = exceptionFormatter.toMultilineString(error, "    ").split("\n");

            expect(lines[0]).toBe("Error: refused");
            expect(lines[1]).toBe('    properties={ code="ECONNREFUSED", note="two\\nlines\\u001b[2K" }');
            expect(lines[2]?.startsWith("    at ")).toBe(true);
        });

        test("toMultilineString writes no properties line for an error with no log details", () => {
            const rendered = new ExceptionFormatter().toMultilineString(new Error("plain"));

            expect(rendered).not.toContain("properties=");
        });

        test("toMultilineString writes the errors an AggregateError gathers, each indented below its header", () => {
            const rendered = new ExceptionFormatter().toMultilineString(
                new AggregateError([new Error("first refund"), new Error("second refund")], "Two refunds failed."),
                "  "
            );

            expect(rendered).toContain("  Gathered errors:");
            expect(rendered).toContain("    Error: first refund");
            expect(rendered).toContain("    Error: second refund");
        });
    });

    describe("an error the logger has already written", () => {
        test("is given the same lines of text as the thrown error it was written from", () => {
            const formatter = new ExceptionFormatter();
            const error = new AggregateError(
                [new Error("first refund"), new NamedInConstructorError("second refund")],
                "payment failed",
                { cause: Object.assign(new Error("gateway timeout"), { code: "ETIMEDOUT" }) }
            );

            expect(formatter.writtenErrorToMultilineString(formatter.toSerialisableObject(error), "    ")).toBe(
                formatter.toMultilineString(error, "    ")
            );
        });

        test("uses the same default indent as toMultilineString", () => {
            const formatter = new ExceptionFormatter();
            const error = Object.assign(new Error("boom"), { code: "E1" });

            expect(formatter.writtenErrorToMultilineString(formatter.toSerialisableObject(error))).toBe(formatter.toMultilineString(error));
        });

        test("escapes an injected line break and terminal control in a written error's name and message", () => {
            const formatter = new ExceptionFormatter();
            const rendered = formatter.writtenErrorToMultilineString({
                name: `Forged\nName${ESCAPE}[2K`,
                message: `first line\nFORGED ENTRY${RIGHT_TO_LEFT_OVERRIDE}`,
                stack: [`frame${ESCAPE}[2K`],
            });

            expect(rendered.split("\n")).toHaveLength(2);
            expect(rendered).not.toContain(ESCAPE);
            expect(rendered).not.toContain(RIGHT_TO_LEFT_OVERRIDE);
            expect(rendered).toContain("Forged\\nName");
            expect(rendered).toContain("first line\\nFORGED ENTRY");
        });

        test("writes a written error with no stack frames, no details and no cause as its header alone", () => {
            const rendered = new ExceptionFormatter().writtenErrorToMultilineString({ name: "Refused", message: "no card", stack: [] });

            expect(rendered).toBe("Refused: no card");
        });
    });
});
