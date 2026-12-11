import type { ClassMetadata } from "#voltis/modules/Container/Types/ClassMetadata";

/**
 * Where the container places a class it may have to find again by its
 * class key alone, as a queued job is found on a worker:
 *
 * - `placed`: scanned, exported, and the only class of its name, so a
 *   production build registers it too.
 * - `ambiguous`: in development, more than one scanned class has this
 *   name, and the dev index finds classes by name.
 * - `unexported`: scanned, but its file does not export it, so a
 *   production build would not register it.
 * - `unscanned`: the container knows no such class: it is outside
 *   `modules/` and `shared/`, or, in a production build, the build did
 *   not register it.
 */
export type ClassPlacement =
    | { readonly outcome: "placed"; readonly metadata: ClassMetadata }
    | { readonly outcome: "ambiguous"; readonly candidateClassKeys: readonly string[] }
    | { readonly outcome: "unexported"; readonly metadata: ClassMetadata }
    | { readonly outcome: "unscanned" };
