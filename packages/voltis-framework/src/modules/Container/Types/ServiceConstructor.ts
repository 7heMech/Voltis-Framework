/**
 * Represents any class constructor that the service container can instantiate.
 *
 * At runtime, TypeScript class names and type information are erased, so the
 * container cannot reference a class by its type alone. Instead, it holds a
 * reference to the actual constructor function (the class itself), which can
 * be called with `new` to produce an instance.
 *
 * The generic parameter `InstanceType` narrows the type of the produced instance,
 * providing type-safe resolution when callers pass a concrete class to the container.
 *
 * Example:
 *   // Passing a class as a ServiceConstructor token
 *   container.resolve(UserRepository);   // resolves to UserRepository instance
 *   container.bind(Router, MyRouter);    // binds Router constructor to MyRouter implementation
 *
 * **Why `any[]` rather than `unknown[]`**: the rest-args type sits in
 * contravariant position. `unknown[]` would mean only a constructor whose
 * own parameters are `unknown` could satisfy this shape — i.e. essentially
 * no real class, since any typed parameter (`string`, a config shape,
 * another service) fails the contravariant assignability check. `any[]`
 * is bivariant for parameters, which is what we want here: the container
 * does not care about constructor arg types at the type-system level —
 * it dispatches them at runtime, and the typed parameter shape is
 * enforced where the class is actually constructed (factories, manual
 * `new`).
 *
 * **Why `abstract new` rather than `new`**: TypeScript treats `new ...`
 * as a subtype of `abstract new ...`, so the `abstract` form accepts
 * both concrete classes (`UserRepository`) and abstract base classes
 * (`Clock`, `Repository`). Abstract classes are already used as tokens
 * across the framework — `container.bind(Clock, FrozenClock)` is the
 * canonical pattern — so the token type needs to accept them. Without
 * `abstract`, every abstract-class-as-token call site would need a
 * cast.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see docblock: `any[]` is required for contravariant constructor-parameter assignability.
export type ServiceConstructor<InstanceType = unknown> = abstract new (...args: any[]) => InstanceType;
