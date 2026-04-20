import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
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

export type BoundControllerActions<ControllerInstance extends object> = {
    readonly [MethodName in keyof ControllerInstance as ControllerInstance[MethodName] extends
    (...args: never) => unknown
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
            if (typeof propertyKey !== "string")
            {
                throw new Error(
                    `Controller action references only support string method names. Attempted to access a non-string property on '${controllerClass.name}'.`
                );
            }

            if (disallowedPropertyKeys.has(propertyKey))
            {
                throw new Error(
                    `Property '${propertyKey}' on '${controllerClass.name}' is not a valid controller action reference.`
                );
            }

            const prototypeValue = controllerPrototype[propertyKey];

            if (typeof prototypeValue !== "function")
            {
                throw new Error(
                    `Method '${propertyKey}' does not exist on controller '${controllerClass.name}' or is not a function.`
                );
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
