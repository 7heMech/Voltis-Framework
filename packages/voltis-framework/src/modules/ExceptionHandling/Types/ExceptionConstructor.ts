/**
 * Permissive constructor reference for an exception class.
 *
 * Exception classes vary in their constructor parameter shape — some take a
 * message, some take an errors map, some take a retryAfter, others nothing
 * at all — so we accept any constructor signature here. The framework only
 * relies on the prototype chain for dispatch, never on calling the
 * constructor directly, so a permissive signature is safe.
 *
 * Typed `abstract new` so abstract exception bases register too — the
 * family-wide catch-all pattern (`{ exceptions: [ConsoleError], ... }`)
 * depends on it. Concrete classes remain assignable to an abstract
 * constructor type, so this widening costs nothing.
 *
 * Channel-agnostic: used by the HTTP exception handler index today and
 * reusable by future channels (jobs, queues, CLI commands).
 */
export type ExceptionConstructor = abstract new (...args: never[]) => unknown;
