import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";

/**
 * A tiny, segment-bounded path matcher backing `request.url.is(...)`.
 *
 * Deliberately NOT the route matcher: it captures no parameters and does
 * no specificity sorting, so reusing `DynamicRouteMatcher` would be
 * abstraction-hell. It shares only the wildcard vocabulary and the
 * `normaliseRoutePath` + `slice(1).split("/")` splitting convention with
 * routing.
 *
 * Wildcards (aligned with Voltis routing, and intentionally stricter
 * than Laravel's `*` → `.*`):
 *  - `*`  matches exactly ONE segment of any value (never spans `/`).
 *  - `**` is a greedy tail matching the rest of the path (zero or more
 *    remaining segments); it must be the final pattern segment.
 *
 * Matching is full-path anchored (no substring matches) and
 * case-sensitive, consistent with RFC 3986 path semantics and how the
 * router compares static segments. So `is("admin/*")` matches
 * `/admin/users` but NOT `/admin/users/5` (use `admin/**` for that) nor
 * `/Admin/users`.
 */
export class PathPattern
{
    private readonly patternSegments: readonly string[];
    private readonly hasGreedyTail: boolean;

    private constructor(patternSegments: readonly string[], hasGreedyTail: boolean)
    {
        this.patternSegments = patternSegments;
        this.hasGreedyTail = hasGreedyTail;
    }

    /**
     * Compile a pattern string. Throws if `**` appears anywhere other
     * than as the final segment — a programmer error, surfaced loudly
     * (mirrors the route compiler's greedy-wildcard rule).
     */
    public static compile(pattern: string): PathPattern
    {
        const normalised = normaliseRoutePath(pattern);
        const rawSegments = normalised === "/" ? [] : normalised.slice(1).split("/");

        let hasGreedyTail = false;

        for (let index = 0; index < rawSegments.length; index++)
        {
            if (rawSegments[index] === "**")
            {
                if (index !== rawSegments.length - 1)
                {
                    throw new Error(
                        "A '**' greedy wildcard may only appear as the final segment of a path pattern."
                    );
                }

                hasGreedyTail = true;
            }
        }

        const patternSegments = hasGreedyTail ? rawSegments.slice(0, -1) : rawSegments;

        return new PathPattern(patternSegments, hasGreedyTail);
    }

    /**
     * Whether the given request segments (positional-fidelity split from
     * {@link RequestUrl.segments}) match this pattern.
     */
    public matches(requestSegments: readonly string[]): boolean
    {
        if (this.hasGreedyTail)
        {
            // The prefix must be fully present; any further request
            // segments are absorbed by `**`.
            if (requestSegments.length < this.patternSegments.length)
            {
                return false;
            }
        }
        else if (requestSegments.length !== this.patternSegments.length)
        {
            return false;
        }

        for (let index = 0; index < this.patternSegments.length; index++)
        {
            if (this.segmentMatches(this.patternSegments[index], requestSegments[index]) === false)
            {
                return false;
            }
        }

        return true;
    }

    private segmentMatches(patternSegment: string, requestSegment: string): boolean
    {
        if (patternSegment === "*")
        {
            return true;
        }

        return patternSegment === requestSegment;
    }
}
