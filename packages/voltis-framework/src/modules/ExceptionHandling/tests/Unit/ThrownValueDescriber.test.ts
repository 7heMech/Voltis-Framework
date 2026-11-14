import { describe, expect, test } from "bun:test";

import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

/**
 * Code may throw any value, and the code that describes a failure is the
 * code handling it. Every reader here must answer for every value and
 * never throw: a reader that threw would turn one failure into a second,
 * inside the handler, which in a queue worker crashed the process, and
 * every worker that reserved the job after it.
 */

class ReceiptFailure extends Error
{
    public static readonly displayName: string = "ReceiptFailure";

    public constructor(message: string)
    {
        super(message);
        this.name = "ReceiptFailure";
    }
}

/** An object no `String()` can convert: it has no prototype, so no `toString()`. */
function prototypeLessValue(): object
{
    return Object.create(null) as object;
}

/** An object whose own `toString()` throws when `String()` calls it. */
function valueWhoseTextThrows(): object
{
    return {
        toString: function(): string
        {
            throw new Error("toString() refused");
        },
    };
}

/** A proxy that throws on every operation, `instanceof` and `Symbol.toStringTag` included. */
function revokedProxy(): object
{
    const { proxy, revoke } = Proxy.revocable({}, {});

    revoke();

    return proxy;
}

/** An `Error` whose `message` and `stack` getters throw. */
function errorWhoseFieldsThrow(): Error
{
    const error = new ReceiptFailure("unreadable");

    Object.defineProperty(error, "message", {
        get: function(): string
        {
            throw new Error("message getter refused");
        },
    });
    Object.defineProperty(error, "stack", {
        get: function(): string
        {
            throw new Error("stack getter refused");
        },
    });

    return error;
}

describe("ThrownValueDescriber.messageOf", () =>
{
    test("answers an Error's message, and any other readable value's text, as the expression it replaces does", () =>
    {
        expect(ThrownValueDescriber.messageOf(new ReceiptFailure("the printer was offline"))).toBe("the printer was offline");
        expect(ThrownValueDescriber.messageOf("a thrown string")).toBe("a thrown string");
        expect(ThrownValueDescriber.messageOf(42)).toBe("42");
        expect(ThrownValueDescriber.messageOf(null)).toBe("null");
        expect(ThrownValueDescriber.messageOf(undefined)).toBe("undefined");
        expect(ThrownValueDescriber.messageOf(Symbol("receipt"))).toBe("Symbol(receipt)");
        expect(ThrownValueDescriber.messageOf({ code: 7 })).toBe("[object Object]");
    });

    test("answers a prototype-less object, which String() cannot convert, by its built-in description, marked unreadable", () =>
    {
        expect(() => String(prototypeLessValue())).toThrow();
        expect(ThrownValueDescriber.messageOf(prototypeLessValue())).toBe("[object Object] (its own text could not be read)");
    });

    test("answers an object whose toString() throws the same way", () =>
    {
        expect(ThrownValueDescriber.messageOf(valueWhoseTextThrows())).toBe("[object Object] (its own text could not be read)");
    });

    test("answers a revoked proxy, of which nothing can be read, with the fixed text for an undescribable value", () =>
    {
        expect(ThrownValueDescriber.messageOf(revokedProxy())).toBe(ThrownValueDescriber.UNDESCRIBABLE_VALUE);
        expect(ThrownValueDescriber.UNDESCRIBABLE_VALUE).toBe("[a thrown value that could not be described]");
    });

    test("answers an Error whose message getter throws by its built-in description, and one whose message is not text by that value's text", () =>
    {
        const nonTextMessage = new ReceiptFailure("replaced");

        Object.defineProperty(nonTextMessage, "message", { value: 404 });

        expect(ThrownValueDescriber.messageOf(errorWhoseFieldsThrow())).toBe("[object Error] (its own text could not be read)");
        expect(ThrownValueDescriber.messageOf(nonTextMessage)).toBe("404");
    });

    test("keeps a message's characters as they are, emoji and a lone surrogate included, since describing is not sanitising", () =>
    {
        expect(ThrownValueDescriber.messageOf(new ReceiptFailure("receipt \u{1F9FE} \uD800 sent"))).toBe("receipt \u{1F9FE} \uD800 sent");
    });
});

describe("ThrownValueDescriber.textOf", () =>
{
    test("answers what String() answers for a readable value: an Error's name and message", () =>
    {
        expect(ThrownValueDescriber.textOf(new ReceiptFailure("the printer was offline"))).toBe("ReceiptFailure: the printer was offline");
        expect(ThrownValueDescriber.textOf("a thrown string")).toBe("a thrown string");
    });

    test("answers the values String() cannot convert as messageOf() does, never throwing", () =>
    {
        expect(ThrownValueDescriber.textOf(prototypeLessValue())).toBe("[object Object] (its own text could not be read)");
        expect(ThrownValueDescriber.textOf(valueWhoseTextThrows())).toBe("[object Object] (its own text could not be read)");
        expect(ThrownValueDescriber.textOf(revokedProxy())).toBe(ThrownValueDescriber.UNDESCRIBABLE_VALUE);
    });
});

describe("ThrownValueDescriber.stackOf", () =>
{
    test("answers an Error's stack, and undefined for a value that is not an Error", () =>
    {
        const failure = new ReceiptFailure("the printer was offline");

        expect(ThrownValueDescriber.stackOf(failure)).toBe(failure.stack);
        expect(ThrownValueDescriber.stackOf("a thrown string")).toBeUndefined();
        expect(ThrownValueDescriber.stackOf(prototypeLessValue())).toBeUndefined();
    });

    test("answers undefined for an Error with no stack, one whose stack is not text, and one whose stack getter throws", () =>
    {
        const withoutStack = new ReceiptFailure("no stack");
        const nonTextStack = new ReceiptFailure("odd stack");

        Object.defineProperty(withoutStack, "stack", { value: undefined });
        Object.defineProperty(nonTextStack, "stack", { value: 12 });

        expect(ThrownValueDescriber.stackOf(withoutStack)).toBeUndefined();
        expect(ThrownValueDescriber.stackOf(nonTextStack)).toBeUndefined();
        expect(ThrownValueDescriber.stackOf(errorWhoseFieldsThrow())).toBeUndefined();
    });

    test("answers undefined for a revoked proxy, whose instanceof check throws", () =>
    {
        expect(ThrownValueDescriber.stackOf(revokedProxy())).toBeUndefined();
    });
});

describe("ThrownValueDescriber.causeOf", () =>
{
    test("answers an Error's cause, and undefined for an Error with none or a value that is not an Error", () =>
    {
        const cause = new Error("the socket closed");

        expect(ThrownValueDescriber.causeOf(new ReceiptFailure("x"))).toBeUndefined();
        expect(ThrownValueDescriber.causeOf(new Error("wrapped", { cause: cause }))).toBe(cause);
        expect(ThrownValueDescriber.causeOf({ cause: cause })).toBeUndefined();
    });

    test("answers undefined when the read throws, from a cause getter or a revoked proxy", () =>
    {
        const causeGetterThrows = Object.defineProperty(new ReceiptFailure("x"), "cause", {
            get: function(): unknown
            {
                throw new Error("cause getter refused");
            },
        });

        expect(ThrownValueDescriber.causeOf(causeGetterThrows)).toBeUndefined();
        expect(ThrownValueDescriber.causeOf(revokedProxy())).toBeUndefined();
    });
});

describe("ThrownValueDescriber.constructorOf", () =>
{
    test("answers an object's constructor, and undefined for a primitive or a prototype-less object", () =>
    {
        expect(ThrownValueDescriber.constructorOf(new ReceiptFailure("x"))).toBe(ReceiptFailure);
        expect(ThrownValueDescriber.constructorOf("a thrown string")).toBeUndefined();
        expect(ThrownValueDescriber.constructorOf(null)).toBeUndefined();
        expect(ThrownValueDescriber.constructorOf(prototypeLessValue())).toBeUndefined();
    });

    test("answers undefined when the read throws, from a constructor getter or a revoked proxy", () =>
    {
        const constructorGetterThrows = Object.defineProperty({}, "constructor", {
            get: function(): unknown
            {
                throw new Error("constructor getter refused");
            },
        });

        expect(ThrownValueDescriber.constructorOf(constructorGetterThrows)).toBeUndefined();
        expect(ThrownValueDescriber.constructorOf(revokedProxy())).toBeUndefined();
    });
});
