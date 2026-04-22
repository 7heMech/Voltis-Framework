import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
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
 * to only those methods whose return type is compatible with a route handler: either
 * `HttpResponse` (recommended — gives you a compile-time guarantee that every code path
 * produced a response) or `void` (mutate `context.response` directly and let the
 * framework fall back to the mutated state). Methods returning any other type are
 * filtered out, so passing them to the router causes a TypeScript error at the route
 * registration site.
 */
export type BoundControllerActions<ControllerInstance extends object> = {
    readonly [MethodName in keyof ControllerInstance as ControllerInstance[MethodName] extends
    (...args: never) => HttpResponse | void | Promise<HttpResponse | void>
        ? MethodName
        : never]: ControllerActionReference;
};

export function bindController<ControllerInstance extends object>(
    controllerClass: ServiceConstructor<ControllerInstance>
): BoundControllerActions<ControllerInstance>
{
    const controllerPrototype = controllerClass.prototype as Record<string, unknown>;

    const controllerActionProxy = new Proxy({}, {

        get(_target, propertyKey)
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
                    `Property '${propertyKey}' on '${controllerClass.name}' is not a valid controller action reference.`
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
