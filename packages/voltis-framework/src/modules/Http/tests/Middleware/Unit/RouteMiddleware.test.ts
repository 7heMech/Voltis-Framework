import { describe, expect, test } from "bun:test";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import {
    cloneRouteMiddlewareDefinition,
    createEmptyRouteMiddlewareDefinition,
} from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

class ExampleMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

describe("RouteMiddleware", () => {
    describe("createEmptyRouteMiddlewareDefinition", () => {
        test("returns fresh empty arrays for each call", () => {
            const firstDefinition = createEmptyRouteMiddlewareDefinition();
            const secondDefinition = createEmptyRouteMiddlewareDefinition();

            firstDefinition.before.push(ExampleMiddleware);

            expect(firstDefinition.before).toEqual([ExampleMiddleware]);
            expect(secondDefinition.before).toEqual([]);
            expect(secondDefinition.after).toEqual([]);
            expect(secondDefinition.excluded).toEqual([]);
        });
    });

    describe("cloneRouteMiddlewareDefinition", () => {
        test("clones middleware arrays without sharing references", () => {
            const plainObjectMiddleware = {
                handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
                {
                    return next();
                },
            };

            const originalDefinition = {
                before: [ExampleMiddleware],
                after: [plainObjectMiddleware],
                excluded: [plainObjectMiddleware],
            };

            const clonedDefinition = cloneRouteMiddlewareDefinition(originalDefinition);

            clonedDefinition.before.push(plainObjectMiddleware);
            clonedDefinition.after.push(ExampleMiddleware);
            clonedDefinition.excluded.push(ExampleMiddleware);

            expect(originalDefinition.before).toEqual([ExampleMiddleware]);
            expect(originalDefinition.after).toEqual([plainObjectMiddleware]);
            expect(originalDefinition.excluded).toEqual([plainObjectMiddleware]);
            expect(clonedDefinition.before).toEqual([ExampleMiddleware, plainObjectMiddleware]);
            expect(clonedDefinition.after).toEqual([plainObjectMiddleware, ExampleMiddleware]);
            expect(clonedDefinition.excluded).toEqual([plainObjectMiddleware, ExampleMiddleware]);
        });
    });
});
