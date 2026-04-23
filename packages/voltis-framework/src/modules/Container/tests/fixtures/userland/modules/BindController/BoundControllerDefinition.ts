// Fixture mirroring the framework's recommended controller pattern: the definition
// class is deliberately NON-EXPORTED. Only a wrapper value (here a plain re-export of
// the direct class reference, standing in for the `bindController(...)` proxy) is
// exported. The container must be able to resolve the non-exported class via the
// direct constructor reference captured at module load time, which means its metadata
// must be present in the dependency map and classNameIndex even though the identifier
// never crosses a module boundary through a named export.
//
// This fixture guards against a regression where non-exported classes were filtered
// out of the dependency map, causing `findClassKeyForConstructor` to return null and
// the controller to be constructed with zero DI-injected arguments (`new Ctor()`),
// silently leaving its required dependencies as `undefined`.

export class BoundControllerCollaborator
{
    public identify(): string
    {
        return "bound-controller-collaborator";
    }
}

class BoundControllerDefinition
{
    public constructor(public readonly collaborator: BoundControllerCollaborator) {}

    public identify(): string
    {
        return `bound-controller:${this.collaborator.identify()}`;
    }
}

// Publicly export only the direct class reference as a value (stand-in for the
// `bindController(...)` proxy). Consumers import this constant, not the definition
// class by name — same shape as the real controller pattern.
export const boundControllerHandle = BoundControllerDefinition;
