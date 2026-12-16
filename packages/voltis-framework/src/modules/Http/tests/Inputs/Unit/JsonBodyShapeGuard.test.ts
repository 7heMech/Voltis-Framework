import { describe, expect, test } from "bun:test";

import { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * The limits on a JSON body's shape, checked before anything else walks
 * it. A body inside the byte limit could nest thousands deep or hold a
 * million values, and every later walk of it, the prototype-key check,
 * the input transforms and the freeze, held the server's one thread for
 * as long as that took, or overflowed the call stack and answered 500.
 * This file pins where each limit falls (at the limit passes, one past
 * is refused), which limit a refusal names, that the client is told
 * which limit but not its value or setting, that the check survives any
 * depth `JSON.parse` reads, and that it stops at the first value past
 * a limit.
 */

/** `depth` arrays nested one inside another, around `innermost`. */
function nestedArrays(depth: number, innermost: unknown = 1): unknown
{
    let value: unknown = innermost;

    for (let level = 0; level < depth; level += 1)
    {
        value = [value];
    }

    return value;
}

function refusalOf(guard: JsonBodyShapeGuard, parsedBody: unknown): MalformedInputException
{
    return FailureCapture.thrown(() => guard.refuseOversizedShape(parsedBody), MalformedInputException);
}

const DEPTH_CLIENT_MESSAGE = "The request body nests arrays and objects more deeply than this server accepts.";
const VALUES_CLIENT_MESSAGE = "The request body holds more values than this server accepts.";

describe("JsonBodyShapeGuard", () =>
{
    describe("which limit a refusal names", () =>
    {
        test.each([
            ["the depth limit", { maxDepth: 2 }, [[[1]]], "http.jsonBody.maxDepth", 2],
            ["the value limit", { maxValues: 2 }, [1, 2], "http.jsonBody.maxValues", 2],
        ])("a refusal by %s is an InputLimitExceededException naming its setting and value", (_label, limits, body, setting, limit) =>
        {
            const refusal = FailureCapture.thrown(() => new JsonBodyShapeGuard(limits).refuseOversizedShape(body), InputLimitExceededException);

            expect(refusal.limitSetting).toBe(setting);
            expect(refusal.limit).toBe(limit);
        });
    });

    describe("the depth limit", () =>
    {
        test("a body nested exactly to the limit passes, and one level more is refused", () =>
        {
            const guard = new JsonBodyShapeGuard({ maxDepth: 3 });

            expect(() => guard.refuseOversizedShape(nestedArrays(3))).not.toThrow();
            expect(refusalOf(guard, nestedArrays(4)).message).toBe(
                "The request body nests arrays and objects more than 3 deep, the 'http.jsonBody.maxDepth' limit."
            );
        });

        test("objects count as arrays do, and a container holding only values is one level", () =>
        {
            const guard = new JsonBodyShapeGuard({ maxDepth: 2 });

            expect(() => guard.refuseOversizedShape({ user: { name: "Ada", roles: [] } })).toThrow(MalformedInputException);
            expect(() => guard.refuseOversizedShape({ user: { name: "Ada" } })).not.toThrow();
            expect(() => guard.refuseOversizedShape({ a: 1, b: "x", c: null, d: true })).not.toThrow();
        });

        test("only the deepest branch decides: a deep branch beside shallow ones is refused", () =>
        {
            const guard = new JsonBodyShapeGuard({ maxDepth: 3 });

            expect(() => guard.refuseOversizedShape({ shallow: [1, 2], deep: nestedArrays(3) })).toThrow(MalformedInputException);
        });

        test("a lone string, number, boolean or null is no depth at all, and passes a limit of 1", () =>
        {
            const guard = new JsonBodyShapeGuard({ maxDepth: 1, maxValues: 1 });

            for (const scalar of ["text", 0, false, null])
            {
                expect(() => guard.refuseOversizedShape(scalar)).not.toThrow();
            }
        });

        // Regression: a body nested 100,000 deep, which JSON.parse reads, overflowed
        // the call stack in a later recursive walk and answered 500.
        test("a body nested 100,000 deep is refused as too deep, without overflowing the call stack", () =>
        {
            const refusal = refusalOf(JsonBodyShapeGuard.standard(), JSON.parse(`${"[".repeat(100_000)}${"]".repeat(100_000)}`));

            expect(refusal.clientMessage).toBe(DEPTH_CLIENT_MESSAGE);
        });
    });

    describe("the value limit", () =>
    {
        test("every array, object, string, number, boolean and null counts, the outermost included", () =>
        {
            // 1 object + 1 array + "a" + 2 + true + null + 1 nested object + "b" = 8 values.
            const body = { list: ["a", 2, true, null, { name: "b" }] };

            expect(() => new JsonBodyShapeGuard({ maxValues: 8 }).refuseOversizedShape(body)).not.toThrow();
            expect(refusalOf(new JsonBodyShapeGuard({ maxValues: 7 }), body).message).toBe(
                "The request body holds more than 7 values, the 'http.jsonBody.maxValues' limit."
            );
        });

        test("a wide, shallow body is refused by its count, whatever its depth", () =>
        {
            const body = Array.from({ length: 1_000 }, () => "");

            expect(refusalOf(new JsonBodyShapeGuard({ maxValues: 1_000 }), body).clientMessage).toBe(VALUES_CLIENT_MESSAGE);
        });

        test("the check stops at the first value past the limit, so a refused body costs no more than the limit", () =>
        {
            // An array whose fourth element throws when read: with a limit of
            // 3 values, the root and two elements are counted, the third is one
            // too many, and the fourth is never read.
            const body: unknown[] = ["a", "b", "c"];

            Object.defineProperty(body, 3, {
                enumerable: true,
                get: function (): never
                {
                    throw new Error("The guard read a value past the one that broke the limit.");
                },
            });

            expect(refusalOf(new JsonBodyShapeGuard({ maxValues: 3 }), body).clientMessage).toBe(VALUES_CLIENT_MESSAGE);
        });
    });

    describe("what the client is told", () =>
    {
        test.each([
            ["the depth limit", { maxDepth: 1 }, [[1]], DEPTH_CLIENT_MESSAGE],
            ["the value limit", { maxValues: 1 }, [1], VALUES_CLIENT_MESSAGE],
        ])("a refusal by %s names the limit it broke, not its value or setting, which stay in the message for the server", (_label, limits, body, clientMessage) =>
        {
            const refusal = refusalOf(new JsonBodyShapeGuard(limits), body);

            expect(refusal.clientMessage).toBe(clientMessage);
            expect(refusal).toBeInstanceOf(InputLimitExceededException);
            expect(refusal.clientMessage).not.toContain("http.jsonBody");
            expect(refusal.message).toContain("http.jsonBody");
            expect(refusal.statusCode).toBe(400);
            expect(refusal.code).toBe("malformed_input");
        });
    });

    describe("the defaults", () =>
    {
        test("a guard built with no limits, and standard(), hold a body to 64 levels and 100,000 values", () =>
        {
            for (const guard of [new JsonBodyShapeGuard(), JsonBodyShapeGuard.standard()])
            {
                expect(() => guard.refuseOversizedShape(nestedArrays(64))).not.toThrow();
                expect(() => guard.refuseOversizedShape(nestedArrays(65))).toThrow(MalformedInputException);
                expect(() => guard.refuseOversizedShape(Array.from({ length: 99_999 }, () => 0))).not.toThrow();
                expect(() => guard.refuseOversizedShape(Array.from({ length: 100_000 }, () => 0))).toThrow(MalformedInputException);
            }

            expect([JsonBodyShapeGuard.DEFAULT_MAX_DEPTH, JsonBodyShapeGuard.DEFAULT_MAX_VALUES]).toEqual([64, 100_000]);
        });

        test("a limit given alone leaves the other at its default", () =>
        {
            const guard = new JsonBodyShapeGuard({ maxDepth: 2 });

            expect(() => guard.refuseOversizedShape(Array.from({ length: 99_999 }, () => 0))).not.toThrow();
        });

        test("standard() hands back one shared guard", () =>
        {
            expect(JsonBodyShapeGuard.standard()).toBe(JsonBodyShapeGuard.standard());
        });
    });
});
