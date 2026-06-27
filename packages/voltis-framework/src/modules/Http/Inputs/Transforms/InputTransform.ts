// The contract every input transform implements. A transform receives the fully
// parsed request input — a JSON value, or the record built from a form body — and
// returns the transformed input. Transforms run at body-view build time, in the order
// declared on the HTTP kernel's `inputTransforms` list, immediately before the parsed
// view is frozen. They are never middleware: middleware is request/response behaviour;
// a transform reshapes parsed input one lifecycle phase earlier, at the parse layer.
export interface InputTransform
{
    apply(input: unknown): unknown;
}

// An input transform class reference: a class the container can construct into an
// `InputTransform`. The no-argument shape is the list/registry type only — the real
// constructor may declare injected dependencies, which the service container supplies
// when it resolves the reference.
export type InputTransformClass<TransformType extends InputTransform = InputTransform> =
    new () => TransformType;

export type InputTransformReference = InputTransformClass;

// A composed, ordered application of the active transforms for a single request: takes
// the parsed input and returns it transformed. The HTTP kernel composes this from the
// resolved transform instances and threads it onto the request, so the request value
// object invokes an opaque function and never resolves transforms itself.
export type InputTransformRunner = (input: unknown) => unknown;
