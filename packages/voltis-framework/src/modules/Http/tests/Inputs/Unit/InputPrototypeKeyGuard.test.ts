import { describe, expect, test } from "bun:test";
import { RequestInputSurface } from "@voltis/modules/Http/Enums/RequestInputSurface";
import { InputPrototypeKeyGuard } from "@voltis/modules/Http/Inputs/InputPrototypeKeyGuard";
import { InputViewFreezer } from "@voltis/modules/Http/Inputs/InputViewFreezer";
import { UnsafeInputKeyException } from "@voltis/modules/Http/Exceptions/UnsafeInputKeyException";
import { DangerousJsonKeyError } from "@voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";

/**
 * The guard every view of a request's input passes through as it is
 * built. It must refuse a key that would change an object's prototype
 * wherever the key sits, accept the keys `PrototypeSafeJson` treats as
 * ordinary data, check the frozen and null-prototype structures the
 * views are made of without failing on them, and turn only
 * `PrototypeSafeJson`'s own finding into the 400: any other failure
 * must unwind as itself, never reported to the client as an unsafe key.
 */

function refusalFor(input: unknown, surface: RequestInputSurface = RequestInputSurface.Body): UnsafeInputKeyException
{
    try
    {
        InputPrototypeKeyGuard.refuseDangerousKeys(input, surface);
    }
    catch (error)
    {
        if (error instanceof UnsafeInputKeyException)
        {
            return error;
        }

        throw error;
    }

    throw new Error("Expected the guard to refuse the input, and it accepted it.");
}

function nullPrototypeRecord(entries: Record<string, unknown>): Record<string, unknown>
{
    const record = Object.create(null) as Record<string, unknown>;

    for (const [key, value] of Object.entries(entries))
    {
        Object.defineProperty(record, key, { value: value, enumerable: true, writable: true, configurable: true });
    }

    return record;
}

describe("InputPrototypeKeyGuard", () => {
    describe("refuses a key that would change a prototype, wherever it sits", () => {
        test("an own __proto__ key at the root of the input", () => {
            const refusal = refusalFor(JSON.parse('{"__proto__": {"isAdmin": true}}'));

            expect(refusal.keyName).toBe("__proto__");
            expect((refusal.cause as DangerousJsonKeyError).jsonPath).toBe("$");
        });

        test("an own __proto__ key inside an object inside an array, reported at that object's location", () => {
            const refusal = refusalFor(JSON.parse('{"events": [{"metadata": {"__proto__": {"isAdmin": true}}}]}'));

            expect((refusal.cause as DangerousJsonKeyError).jsonPath).toBe("$.events[0].metadata");
        });

        test("an own __proto__ key whose value is not an object, since the key itself is the vector", () => {
            expect(refusalFor(JSON.parse('{"__proto__": "x"}')).keyName).toBe("__proto__");
        });

        test("a constructor key whose object value holds a prototype key", () => {
            const refusal = refusalFor(JSON.parse('{"constructor": {"prototype": {"isAdmin": true}}}'));

            expect(refusal.keyName).toBe("constructor");
        });

        test("the surface the caller names is the one the refusal carries", () => {
            const refusal = refusalFor(JSON.parse('{"__proto__": {}}'), RequestInputSurface.Query);

            expect(refusal.surface).toBe(RequestInputSurface.Query);
        });
    });

    describe("accepts the keys PrototypeSafeJson treats as ordinary data", () => {
        test("constructor holding a plain value or an object without prototype, a lone prototype key, and look-alike names", () => {
            const input = JSON.parse(
                '{"constructor": "Event", "settings": {"constructor": {"name": "x"}}, "prototype": {"x": 1}, "__PROTO__": 1, "proto": 2, "_proto_": 3}'
            );

            expect(() => InputPrototypeKeyGuard.refuseDangerousKeys(input, RequestInputSurface.Body)).not.toThrow();
        });

        test("scalars, null, empty containers and a top-level array of plain objects", () => {
            for (const input of ["__proto__", 0, null, true, {}, [], [{ name: "a" }, { name: "b" }]])
            {
                expect(() => InputPrototypeKeyGuard.refuseDangerousKeys(input, RequestInputSurface.Body)).not.toThrow();
            }
        });

        test("leaves accepted input exactly as it was: the guard only reads", () => {
            const input = JSON.parse('{"title": "Launch", "tags": ["a", "b"], "settings": {"colour": "red"}}');
            const before = JSON.stringify(input);

            InputPrototypeKeyGuard.refuseDangerousKeys(input, RequestInputSurface.Body);

            expect(JSON.stringify(input)).toBe(before);
        });
    });

    describe("checks the structures the views are made of", () => {
        test("a deep-frozen input is refused with the 400, not a TypeError from a failed delete", () => {
            const frozen = InputViewFreezer.freeze(JSON.parse('{"metadata": {"__proto__": {"isAdmin": true}}}'));

            expect(refusalFor(frozen).keyName).toBe("__proto__");
        });

        test("a null-prototype input, as the form and query expander builds it, is refused", () => {
            const view = nullPrototypeRecord({ metadata: nullPrototypeRecord({ ["__proto__"]: nullPrototypeRecord({ isAdmin: "1" }) }) });

            expect(Object.hasOwn(view["metadata"] as object, "__proto__")).toBe(true);
            expect((refusalFor(view).cause as DangerousJsonKeyError).jsonPath).toBe("$.metadata");
        });

        test("a File leaf is checked as an object with no own keys, and accepted", () => {
            const input = nullPrototypeRecord({ avatar: new File(["x"], "avatar.png") });

            expect(() => InputPrototypeKeyGuard.refuseDangerousKeys(input, RequestInputSurface.Body)).not.toThrow();
        });
    });

    describe("turns only PrototypeSafeJson's finding into the 400", () => {
        test("a failure while reading the input unwinds as itself, not as an UnsafeInputKeyException", () => {
            const readFailure = new Error("The object could not be read.");
            const unreadable = new Proxy({}, {
                getOwnPropertyDescriptor: function()
                {
                    throw readFailure;
                },
            });

            let thrown: unknown = null;

            try
            {
                InputPrototypeKeyGuard.refuseDangerousKeys(unreadable, RequestInputSurface.Body);
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBe(readFailure);
        });
    });
});
