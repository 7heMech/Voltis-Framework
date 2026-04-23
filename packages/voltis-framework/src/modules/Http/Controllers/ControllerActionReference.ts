import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * A globally unique, namespaced symbol used as a runtime brand on controller action references.
 *
 * Using a Symbol (rather than a string key) makes this unforgeable — no userland code can
 * accidentally produce an object that passes the `isControllerActionReference` guard without
 * going through `bindController()`.
 *
 * `Symbol.for(...)` ensures the same symbol identity is shared across the whole JS runtime
 * (e.g. across module re-evaluations or multiple imports of this file).
 */
export const controllerActionReferenceBrand: unique symbol = Symbol.for("voltis.controller-action-reference");

/**
 * Represents a reference to a specific controller action, ready to be invoked by the framework.
 *
 * This is produced by `bindController()` when a userland developer writes something like:
 *   `CalendarController.index`
 *
 * The router stores this reference instead of a plain function, and `ControllerActionInvoker`
 * uses it at request time to resolve the controller class from the container, inject its
 * dependencies, and call the named method.
 *
 * The branded symbol property ensures only objects created by `bindController()` can satisfy
 * this type — it cannot be accidentally faked by any plain object.
 */
export type ControllerActionReference = {
    readonly [controllerActionReferenceBrand]: true;
    readonly controllerClass: ServiceConstructor;
    readonly methodName: string;
};

/**
 * Runtime type guard to check whether an unknown value is a `ControllerActionReference`.
 *
 * Used by the router when dispatching a route handler — it uses this guard to distinguish
 * between a plain route handler function and a controller action reference, so it knows
 * to delegate to `ControllerActionInvoker` rather than calling the value directly.
 *
 * The brand symbol check ensures only references created by `bindController()` will pass,
 * never plain objects or functions that happen to have `controllerClass` and `methodName`.
 */
export function isControllerActionReference(candidate: unknown): candidate is ControllerActionReference
{
    if (candidate === null || typeof candidate !== "object")
    {
        return false;
    }

    // Check for the presence of the brand symbol with value `true` to confirm this object was
    // produced by bindController() and is a genuine ControllerActionReference.
    return (candidate as { [controllerActionReferenceBrand]?: true })[controllerActionReferenceBrand] === true;
}
