/**
 * Matches a route name against a glob pattern for `request.routeIs(...)`.
 *
 * `*` is a wildcard matching any sequence of characters (including the `.`
 * separator), every other character is literal, and the match is anchored to
 * the whole name. So `users.*` matches `users.index` and `users.show`,
 * `*.destroy` matches `posts.destroy`, and a pattern with no `*` is an
 * exact-name comparison.
 *
 * This is deliberately NOT {@link PathPattern}: that matches slash-separated
 * URL path segments, whereas route names are dot-separated identifiers with
 * different wildcard semantics.
 */
export class RouteNamePattern
{
    public static matches(pattern: string, routeName: string): boolean
    {
        // Compile the glob to an anchored regex: each `*` becomes `.*`, and the
        // literal segments between them are regex-escaped so they match verbatim.
        // A pattern with no `*` compiles to `^literal$` — i.e. an exact match.
        const expression = pattern
            .split("*")
            .map((literalSegment) => RouteNamePattern.escapeLiteral(literalSegment))
            .join(".*");

        return new RegExp(`^${expression}$`).test(routeName);
    }

    private static escapeLiteral(literal: string): string
    {
        return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
}
