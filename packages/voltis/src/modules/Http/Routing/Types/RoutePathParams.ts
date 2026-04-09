// Flattens inferred intersection types into a cleaner object shape for editor/tooling display.
// Without this, deeply nested param intersections show as "A & B & C" in IDE tooltips
// instead of a clean "{ id: string; slug: string }".
type Simplify<Type> = {
    [Key in keyof Type]: Type[Key];
} & {};

// Recursively strips all leading "/" characters from a path type.
// e.g. "///users/:id" -> "users/:id"
type TrimLeadingSlashes<Path extends string> = Path extends `/${infer Rest}`
    ? TrimLeadingSlashes<Rest>
    : Path;

// Recursively strips all trailing "/" characters from a path type.
// e.g. "/users/:id///" -> "/users/:id"
type TrimTrailingSlashes<Path extends string> = Path extends `${infer Rest}/`
    ? TrimTrailingSlashes<Rest>
    : Path;

// Ensures a path always has a leading "/".
// e.g. "users/:id" -> "/users/:id", "" -> "/"
type EnsureLeadingSlash<Path extends string> = Path extends ""
    ? "/"
    : Path extends `/${string}`
        ? Path
        : `/${Path}`;

// Joins a group prefix and a route path into a single normalised path type.
// Handles edge cases where either the prefix or the path is "/" or empty.
// e.g. ComposeRoutePath<"/api", "users/:id"> -> "/api/users/:id"
// e.g. ComposeRoutePath<"/", "users/:id"> -> "users/:id"
type ComposeRoutePath<Prefix extends string, Path extends string> = Prefix extends "" | "/"
    ? Path
    : Path extends "" | "/"
        ? Prefix
        : `${EnsureLeadingSlash<TrimTrailingSlashes<Prefix>>}/${TrimLeadingSlashes<Path>}`;

// Normalises a single route path to always have a leading "/" and no trailing "/".
// e.g. "users/:id/" -> "/users/:id"
type NormaliseTypeRoutePath<Path extends string> = EnsureLeadingSlash<TrimTrailingSlashes<Path>>;

// Strips a regex constraint from a param segment name so only the param name is kept.
// e.g. "id(\d+)" -> "id"
type ExtractParamName<Segment extends string> = Segment extends `${infer ParamName}(${string})`
    ? ParamName
    : Segment;

// Infers the param type for a single route segment.
// Handles all supported param kinds:
//   :id        -> required param  { id: string }
//   :id?       -> optional param  { id?: string }
//   :id(\d+)   -> constrained param (still inferred as string, constraint is a runtime-only concern)
//   *          -> single wildcard  { wildcard: string }
//   **         -> greedy wildcard  { greedyWildcard: string }
//   (anything else) -> static segment, no param -> {}
type SegmentRouteParams<Segment extends string> = Segment extends `:${infer ParamName}?`
    ? {
        [Key in ExtractParamName<ParamName>]?: string;
    }
    : Segment extends `:${infer ParamName}`
        ? {
            [Key in ExtractParamName<ParamName>]: string;
        }
        : Segment extends "*"
            ? {
                wildcard: string;
            }
            : Segment extends "**"
                ? {
                    greedyWildcard: string;
                }
                : {};

// Recursively walks all "/" separated segments of a path and merges their inferred param types.
// e.g. "teams/:teamId/users/:userId" -> { teamId: string } & { userId: string }
type ExtractRouteParamsFromSegments<Path extends string> = Path extends `${infer Segment}/${infer Rest}`
    ? SegmentRouteParams<Segment> & ExtractRouteParamsFromSegments<Rest>
    : SegmentRouteParams<Path>;

// Generic fallback param map used when no specific route param type is inferred.
export type RouteParamValues = Readonly<Record<string, string | undefined>>;

// Joins a group prefix and a route path at the type level.
// Used by router and group registrar to propagate the full path type into handler param inference.
// e.g. JoinRoutePaths<"/api/:version", "/users/:id"> -> "/api/:version/users/:id"
export type JoinRoutePaths<Prefix extends string, Path extends string> = NormaliseTypeRoutePath<
    ComposeRoutePath<Prefix, Path>
>;

// Infers the typed route params object from a route path string literal.
// This is the main export used by router and group method signatures.
// e.g. InferRoutePathParams<"/users/:id/posts/:postId?"> -> { id: string; postId?: string }
export type InferRoutePathParams<Path extends string> = Simplify<
    ExtractRouteParamsFromSegments<TrimLeadingSlashes<NormaliseTypeRoutePath<Path>>>
>;
