import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * What `ServiceContainer.validateGraph()` takes.
 * `additionalRootConstructors` are classes the container resolves at
 * runtime though no binding names them — the event listeners and
 * subscribers the modules registered, and the jobs they scheduled —
 * whose dependencies are walked as a class binding's are, so a wiring
 * error below one fails the boot.
 */
export type GraphValidationOptions = {
    readonly additionalRootConstructors?: readonly ServiceConstructor[];
};
