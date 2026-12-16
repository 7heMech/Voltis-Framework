import { describe, expect, test } from "bun:test";

import { RouteUrlGenerationError } from "#voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";
import { UnknownRouteNameError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
import { MissingRouteParameterError } from "#voltis/modules/Http/Routing/Errors/MissingRouteParameterError";
import { InvalidRouteParameterError } from "#voltis/modules/Http/Routing/Errors/InvalidRouteParameterError";
import { UnknownRouteActionError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteActionError";
import { AmbiguousRouteActionError } from "#voltis/modules/Http/Routing/Errors/AmbiguousRouteActionError";
import { DuplicateRouteNameError } from "#voltis/modules/Http/Routing/Errors/DuplicateRouteNameError";
import { InvalidRouteNameError } from "#voltis/modules/Http/Routing/Errors/InvalidRouteNameError";

/**
 * Locks the reverse-routing error family onto the public `voltis/http` barrel.
 *
 * {@link RouteUrlGenerationError}'s own JSDoc documents the userland contract:
 * catch the whole family with `{ exceptions: [RouteUrlGenerationError], handler }`
 * — prototype-chain dispatch matches every subclass. That contract is only
 * honourable if the base AND its subclasses are reachable from the single public
 * entry point. These tests assert (a) each barrel re-export is the SAME symbol as
 * its canonical class, so a renamed or dropped export breaks the build rather
 * than silently shrinking the public surface, and (b) every concrete subclass is
 * genuinely an instance of the exported base, so the documented catch-all
 * registration actually matches a thrown error.
 */

// Each concrete subclass paired with a constructed instance, so the instanceof /
// catch-all assertions exercise a REAL error object, not just a class reference.
// Constructor args mirror the real throw sites (route name, parameter, action).
const concreteErrors = [
    { name: "UnknownRouteNameError", subclass: UnknownRouteNameError, instance: new UnknownRouteNameError("users.show") },
    { name: "MissingRouteParameterError", subclass: MissingRouteParameterError, instance: new MissingRouteParameterError("users.show", "id") },
    { name: "InvalidRouteParameterError", subclass: InvalidRouteParameterError, instance: new InvalidRouteParameterError("users.show", "id", "abc", "[0-9]+") },
    { name: "UnknownRouteActionError", subclass: UnknownRouteActionError, instance: new UnknownRouteActionError("UserController", "show") },
    { name: "AmbiguousRouteActionError", subclass: AmbiguousRouteActionError, instance: new AmbiguousRouteActionError("UserController", "update", 2) },
    { name: "DuplicateRouteNameError", subclass: DuplicateRouteNameError, instance: new DuplicateRouteNameError("users.show") },
    { name: "InvalidRouteNameError", subclass: InvalidRouteNameError, instance: new InvalidRouteNameError("users show") },
] as const;

describe("RouteUrlGenerationError family — public API on the voltis/http barrel", () => {

    describe("barrel re-exports the canonical constructors", () => {

        test("re-exports the RouteUrlGenerationError base as the same symbol as its canonical class", async () => {
            const httpPublicApi = await import("#voltis/modules/Http/main");

            expect(httpPublicApi.RouteUrlGenerationError).toBe(RouteUrlGenerationError);
        });

        for (const concreteError of concreteErrors)
        {
            test(`re-exports ${concreteError.name} as the same symbol as its canonical class`, async () => {
                const httpPublicApi = await import("#voltis/modules/Http/main");

                expect(httpPublicApi[concreteError.name]).toBe(concreteError.subclass);
            });
        }
    });

    describe("the documented catch-all: every subclass is an instance of the exported base", () => {
        // This is exactly what makes `{ exceptions: [RouteUrlGenerationError],
        // handler }` match the whole family — prototype-chain dispatch keys on
        // this instanceof relationship. If a subclass ever stopped extending the
        // base, the catch-all the JSDoc promises would silently miss it.

        for (const concreteError of concreteErrors)
        {
            test(`${concreteError.name} is instanceof both RouteUrlGenerationError and Error`, () => {
                expect(concreteError.instance).toBeInstanceOf(RouteUrlGenerationError);
                expect(concreteError.instance).toBeInstanceOf(Error);
            });
        }

        test("the catch-all matches a thrown subclass through the BARREL base symbol, not just the deep import", async () => {
            // Userland writes the handler mapping against the barrel export, so the
            // instanceof relationship must hold against that exact symbol — proving
            // the re-export is the same constructor the prototype chain points to.
            const httpPublicApi = await import("#voltis/modules/Http/main");
            const thrownError: unknown = new UnknownRouteNameError("users.show");

            expect(thrownError).toBeInstanceOf(httpPublicApi.RouteUrlGenerationError);
        });
    });

    test("every concrete subclass implements the abstract, machine-readable `code` identifier", () => {
        // The base declares `abstract readonly code`; each subclass commits to a
        // stable string id userland can switch on. Pin that none ship empty.
        for (const concreteError of concreteErrors)
        {
            expect(typeof concreteError.instance.code).toBe("string");
            expect(concreteError.instance.code.length).toBeGreaterThan(0);
        }
    });
});
