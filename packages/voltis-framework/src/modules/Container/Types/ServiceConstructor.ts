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
 */
export type ServiceConstructor<InstanceType = unknown> = new (...args: unknown[]) => InstanceType;
