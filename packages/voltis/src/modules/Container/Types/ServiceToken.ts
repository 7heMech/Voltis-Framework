import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * The unified key type used to identify and resolve services in the container.
 *
 * A token is either:
 *
 * - A **string** — used when binding or resolving by interface name (e.g. `'UserRepositoryInterface'`).
 *   This is required when you have an interface or abstract type that TypeScript erases at runtime
 *   and cannot be referenced as a constructor.
 *
 * - A **ServiceConstructor** — used when binding or resolving by the class itself (e.g. `UserRepository`).
 *   This is the preferred form for concrete classes since it is type-safe and refactor-safe.
 *
 * The generic parameter `InstanceType` lets callers get a typed result back from the container
 * without needing to assert the type manually.
 *
 * Examples:
 *   container.resolve('UserRepositoryInterface')  // string token
 *   container.resolve(UserRepository)             // constructor token
 *   container.bind('UserRepositoryInterface', UserRepository)
 */
export type ServiceToken<InstanceType = unknown> = string | ServiceConstructor<InstanceType>;
