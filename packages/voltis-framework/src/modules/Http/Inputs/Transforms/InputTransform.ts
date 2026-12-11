import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";

// The contract every input transform implements. A transform receives the fully
// parsed request input — a JSON value, or the record built from a form body — and
// returns the transformed input. Transforms run at body-view build time, in the order
// declared on the HTTP kernel's `inputTransforms` list, immediately before the parsed
// view is frozen. They are never middleware: middleware is request/response behaviour;
// a transform reshapes parsed input one lifecycle phase earlier, at the parse layer.
export interface InputTransform
{
    /**
     * Transform the parsed input and **return the result** — the framework
     * composes transforms by threading each return value into the next and reads
     * the returned value back, so `apply` must never mutate-and-forget.
     *
     * The contract is deliberately asymmetric, because the input is the
     * freshly-parsed body (not yet shared with anything):
     *  - an **object or array** root may be mutated in place and returned by
     *    identity — the built-ins do this via `StringLeafWalker`, so composing
     *    transforms re-mutate one reference and the JSON path memoises a single
     *    object; no defensive copy is needed;
     *  - a **primitive** root (string, number) must be returned as a NEW value,
     *    since a primitive cannot be mutated in place.
     *
     * Whatever the shape, the return value must be **data** — plain objects,
     * arrays, and primitives, with any multipart `File` parts left in place.
     * Returning a non-cloneable value (a function, symbol, promise, or stream)
     * violates the contract: the transformed body is shared with
     * `request.validate(...)`, whose mutable snapshot is taken with
     * `structuredClone`, and a non-data value makes that snapshot fail loud
     * with `NonCloneableTransformResultError` naming the transform layer as
     * the culprit.
     */
    apply(input: unknown): unknown;
}

// An input transform class reference: any class the service container can construct
// into an `InputTransform`. It is the framework's canonical DI token shape
// (`ServiceConstructor`), so a transform may declare injected constructor
// dependencies — the no-argument built-ins and a userland transform that takes a
// service are both assignable. The container supplies the dependencies when it
// resolves the reference (built-ins via framework-singleton registration; userland
// transforms via the same AST dependency-map path that wires controllers and
// middleware). The transform instance is then resolved once and cached for the app's
// lifetime (see `InputTransformResolver`), so — unlike a per-request controller — it
// must inject only singletons, never request-scoped services.
export type InputTransformReference = ServiceConstructor<InputTransform>;

// A composed, ordered application of the active transforms for a single request: takes
// the parsed input and returns it transformed. The HTTP kernel composes this from the
// resolved transform instances and threads it onto the request, so the request value
// object invokes an opaque function and never resolves transforms itself.
export type InputTransformRunner = (input: unknown) => unknown;
