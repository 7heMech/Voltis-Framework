import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import {
    controllerActionReferenceBrand,
    type ControllerActionReference,
} from "@voltis/modules/Http/Controllers/ControllerActionReference";

const disallowedPropertyKeys: ReadonlySet<PropertyKey> = new Set([
    "constructor",
    "prototype",
    "__proto__",
    "name",
    "length",
    "apply",
    "bind",
    "call",
    "toString",
    "valueOf",
]);

/**
 * Exposes a controller class's public methods as controller action references, filtered
 * to only those methods whose return type is compatible with a route handler — methods
 * that return an `HttpResponse` (synchronously or asynchronously).
 *
 * Every request has a single response object — `context.response` — and every action
 * must return that instance. No other return shape is valid:
 *
 * - **Return `context.response`** (required). `return context.response.json(...)` is
 *   the idiomatic form. For no-body responses use `empty()` (defaults to 204) or its
 *   `noContent()` alias. Declaring `Promise<HttpResponse>` gives you a compile-time
 *   guarantee that every branch returns.
 *
 * Methods returning `void`, returning a fresh `HttpResponse`, or returning any other
 * type are filtered out of the bound-action proxy at compile time — passing them to
 * the router produces a TypeScript error at the route registration site. The runtime
 * invoker also throws if a bypass slips through (for example, via an `any` return
 * type or a cast through `unknown`), or if a fresh `HttpResponse` instance is
 * returned — the latter would silently strip framework decorators such as CORS
 * headers that live on `context.response`.
 *
 * ### Why strict `context.response`?
 *
 * Any framework-level middleware that decorates responses on the way out of the
 * onion — CORS headers, response timing, tracing, compression — writes to
 * `context.response`. Pinning the action contract to that single instance
 * guarantees every decorator lands on the final response.
 */
export type BoundControllerActions<ControllerInstance extends object> = {
    readonly [MethodName in keyof ControllerInstance as ControllerInstance[MethodName] extends
    (...args: never) => HttpResponse | Promise<HttpResponse>
        ? MethodName
        : never]: ControllerActionReference;
};

/**
 * Constructor shape for controller definition classes. Unlike {@link ServiceConstructor},
 * this permits arbitrary constructor parameters — dependencies are satisfied by the container
 * when the controller is instantiated, so the arity does not need to match a uniform tuple.
 */
export type ControllerDefinitionConstructor<ControllerInstance extends object> =
    new (...args: never[]) => ControllerInstance;

export function bindController<ControllerInstance extends object>(
    controllerClass: ControllerDefinitionConstructor<ControllerInstance>
): BoundControllerActions<ControllerInstance>
{
    const controllerPrototype = controllerClass.prototype as Record<string, unknown>;

    const controllerActionProxy = new Proxy({}, {

        get: function(_target, propertyKey)
        {
            // JS engines routinely probe objects for Symbol properties (Symbol.toPrimitive,
            // Symbol.toStringTag, Node's inspect symbol, etc.) during logging, template-literal
            // coercion, and debugger inspection. Returning undefined gracefully lets those
            // internals work instead of crashing with a confusing error.
            if (typeof propertyKey !== "string")
            {
                return undefined;
            }

            if (disallowedPropertyKeys.has(propertyKey))
            {
                throw new Error(
                    `Property '${propertyKey}' on '${readConstructorName(controllerClass)}' is not a valid controller action reference.`
                );
            }

            const prototypeValue = controllerPrototype[propertyKey];

            // Return undefined for any string property that is not a controller method.
            // JS engines access well-known string properties like `then` to check thenability
            // (during Promise.resolve, returning from async functions, etc.), and other string
            // properties during serialisation, inspection, and comparisons. Throwing here would
            // break those interactions. Typos like `CalendarController.indx` are still caught —
            // the router rejects undefined handlers at route registration time.
            if (typeof prototypeValue !== "function")
            {
                return undefined;
            }

            const controllerActionReference: ControllerActionReference = {
                [controllerActionReferenceBrand]: true,
                controllerClass: controllerClass as ServiceConstructor,
                methodName: propertyKey,
            };

            return controllerActionReference;
        },
    });

    return controllerActionProxy as BoundControllerActions<ControllerInstance>;
}
