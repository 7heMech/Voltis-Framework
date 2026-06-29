// A trivial userland service the DI'd input transform depends on. Its only job
// is to hand back a marker string. The transform prepends this marker to the
// body's `marked` field, so over the wire the marker proves the service was
// constructor-injected into the transform: without injection the transform
// could not obtain the marker, and the echoed `marked` value would be unprefixed.
//
// It is a concrete class with no dependencies of its own, so the AST dependency
// map auto-resolves it the same way it resolves the EchoController — no explicit
// binding in EchoModule.register() is required.
export class MarkerService
{
    public marker(): string
    {
        return "marked-by-service:";
    }
}
