/**
 * Why one of the framework's own jobs could not be registered:
 *
 * - `not-a-job`: the class does not extend `Job`.
 * - `invalid-name`: the name it is registered under is not a plain class
 *   name, so its key could not be read back as one.
 * - `duplicate-name`: another job is already registered under the name.
 * - `duplicate-class`: the class is already registered.
 * - `no-transient-factory`: the class has no transient framework factory
 *   on the container, so nothing could build a fresh instance of it for
 *   each attempt. A userland binding of the class does not count: a
 *   framework class is not scanned, so only its factory can build it.
 * - `exception-handler-not-registered`: the class names an exception
 *   handler that has no framework factory on the container. In
 *   development the container would still build such a handler, from the
 *   class alone, but a built app cannot, so the handler would be found
 *   missing only in production, on the first failure it was meant to
 *   decide.
 */
export type FrameworkJobRegistrationReason =
    | "not-a-job"
    | "invalid-name"
    | "duplicate-name"
    | "duplicate-class"
    | "no-transient-factory"
    | "exception-handler-not-registered";
