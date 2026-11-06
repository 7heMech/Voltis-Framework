/**
 * Why a class cannot run as a job:
 *
 * - `not-a-job`: it does not extend `Job`.
 * - `not-transient`: it is bound as a singleton or request-scoped, though
 *   each attempt keeps its payload and context on its own instance.
 * - `ambiguous`: in development, another scanned class has the same name.
 * - `unexported`: its file does not export it.
 * - `unscanned`: it is not in a file under `modules/` or `shared/`.
 * - `unreadable-handle-parameters`: its `handle()` is inherited and takes
 *   parameters, which the container only reads off a class's own methods.
 */
export type InvalidJobClassReason =
    | "not-a-job"
    | "not-transient"
    | "ambiguous"
    | "unexported"
    | "unscanned"
    | "unreadable-handle-parameters";
