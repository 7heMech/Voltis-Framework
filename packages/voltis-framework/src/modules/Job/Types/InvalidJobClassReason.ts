/**
 * Why a class cannot run as queued work:
 *
 * - `not-a-job`: it does not extend `Job`.
 * - `not-a-listener`: a class queued as a listener does not extend
 *   `Listener` with a `handle()` method.
 * - `not-an-event`: a class queued for a listener is not an
 *   application event.
 * - `not-transient`: it is bound as a singleton or request-scoped, though
 *   each attempt keeps its payload and context on its own instance.
 * - `ambiguous`: in development, another scanned class has the same name.
 * - `unexported`: its file does not export it.
 * - `unscanned`: it is not in a file under `modules/` or `shared/`.
 * - `unreadable-handle-parameters`: its `handle()` is inherited and takes
 *   parameters, which the container only reads off a class's own methods.
 * - `framework-handle-parameters`: it is one of the framework's own jobs,
 *   whose class is not scanned, and its `handle()` takes parameters, which
 *   nothing could inject.
 * - `not-a-framework-job`: framework code queued or scheduled it as one of
 *   the framework's own jobs, and it is not registered as one.
 */
export type InvalidJobClassReason =
    | "not-a-job"
    | "not-a-listener"
    | "not-an-event"
    | "not-transient"
    | "ambiguous"
    | "unexported"
    | "unscanned"
    | "unreadable-handle-parameters"
    | "framework-handle-parameters"
    | "not-a-framework-job";
