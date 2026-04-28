// Fixture exercising the value-alias export path: the definition class is declared
// without an `export` keyword on the class itself, but is re-exposed as a value
// through `export const boundControllerHandle = BoundControllerDefinition`.
//
// This is one of the supported "static export paths" the dependency-map compiler
// recognises as making a class registry-eligible. The bundler keeps the class
// alive (it is referenced by an exported binding) and the class registry imports
// it via the alias name — `import { boundControllerHandle as cls0 } from "…"` —
// so identity-based runtime lookups succeed in both dev (`bun run main.ts`) and
// minified production bundles (`voltis build`).
//
// The fixture pins this contract: a regression that classifies the value alias
// as `NONE` would silently drop the class from the registry and revert the
// minification-unsafe `classNameIndex` fallback path.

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

// In real userland, `export const CalendarController = bindController(CalendarControllerDefinition)`
// exports the action-reference **proxy**, not the definition class. This fixture
// deliberately exports the **constructor** instead so container / map-compilation
// tests stay free of `voltis/http`, while still matching the same **export surface**
// idea: a named value export (`boundControllerHandle`) gives a static path for the
// bundler and registry; the definition class itself remains unexported by keyword.
export const boundControllerHandle = BoundControllerDefinition;
