import { describe, expect, test } from "bun:test";

import * as HttpMain from "#voltis/modules/Http/main";
import type { ErrorViewProps, RequestEnding, ResponseFinalisedListener } from "#voltis/modules/Http/main";
import { DuplicateFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/DuplicateFallbackRouteError";
import { FallbackRouteScope } from "#voltis/modules/Http/Routing/Enums/FallbackRouteScope";
import { ScopedFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/ScopedFallbackRouteError";
import { ResponseAlreadyFinalisedError } from "#voltis/modules/Http/Errors/ResponseAlreadyFinalisedError";
import { ViewRenderingUnavailableError } from "#voltis/modules/Http/View/Errors/ViewRenderingUnavailableError";

/**
 * What the view layer added to `voltis/http`, an application imports
 * from it: the props an error view is typed with, the response
 * finalisation types, and the errors a route registration or a response
 * can throw. What only the framework uses stays off it: the error view
 * map, the public file index, the validation redirect and the method
 * override are internal, however near the surface they sit.
 */

// Compiled, never run: each type is importable from voltis/http and has
// the shape an application writes against.
const errorViewProps: ErrorViewProps = { status: 404, message: "Not Found", fieldErrors: {}, requestId: null };
const requestEnding: RequestEnding = "completed";
const finalisedListener: ResponseFinalisedListener = () => undefined;

describe("voltis/http and the view layer", () =>
{
    test("the types an application writes error views and finalisation listeners with are exported", () =>
    {
        expect([errorViewProps.status, requestEnding, typeof finalisedListener]).toEqual([404, "completed", "function"]);
    });

    test.each([
        ["DuplicateFallbackRouteError", DuplicateFallbackRouteError],
        ["ScopedFallbackRouteError", ScopedFallbackRouteError],
        ["FallbackRouteScope", FallbackRouteScope],
        ["ResponseAlreadyFinalisedError", ResponseAlreadyFinalisedError],
        ["ViewRenderingUnavailableError", ViewRenderingUnavailableError],
    ])("%s is exported, as the very class or value the framework throws or reads", (exportName, value) =>
    {
        expect((HttpMain as Readonly<Record<string, unknown>>)[exportName]).toBe(value);
    });

    test.each([
        "ErrorViewMap",
        "ErrorPageRenderer",
        "InvalidErrorViewMappingError",
        "PublicFileIndex",
        "PublicFileResponder",
        "PublicFileNameRule",
        "ValidationFailureRedirect",
        "FormMethodOverride",
        "ReferringPagePolicy",
    ])("%s stays off it", (internalName) =>
    {
        expect(Object.hasOwn(HttpMain, internalName)).toBe(false);
    });
});
