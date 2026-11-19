/**
 * Lets a content security policy reach a Vite development server.
 *
 * In development a page loads its front end from that server, on an
 * origin of its own, and a policy written for production does not name
 * it: the scripts would be refused, and so would the socket the server
 * sends changed modules over. This adds what the page needs to the
 * directives that decide those requests, and to no other:
 *
 * - `script-src`, for the modules the page loads from the server;
 * - `style-src`, for a stylesheet entry, which the page links from the
 *   server;
 * - `connect-src`, for the requests Vite's client makes and, in the
 *   socket's own scheme, for the socket;
 * - `img-src` and `font-src`, for the images and fonts a stylesheet or
 *   a component refers to, which the server addresses to itself;
 * - `worker-src`, which is given `blob:` and not the origin: when the
 *   development server stops, Vite's client waits for it to come back
 *   in a worker it makes from a blob, and reloads the page when it has.
 *
 * `script-src-elem` and `style-src-elem` are given the origin too when
 * the policy has them, since a policy with one reads it for a tag in
 * place of the wider directive.
 *
 * A directive the policy lacks is started from the directive the
 * browser reads in its place, `default-src` for most, so adding a
 * source never drops one the policy allowed. Where the policy has none
 * of those either, it does not limit that kind of request and nothing
 * is added. A lone `'none'` is taken out of a directive that is added
 * to, since `'none'` beside another source is not a valid source list.
 *
 * What this cannot add is permission for inline styles. Vite adds a
 * stylesheet that a script imports to the page as a `<style>` tag,
 * which no origin allows: the policy itself must allow those, with its
 * nonce, which Vite's tags carry, or with `'unsafe-inline'`.
 *
 * The origin is checked to be a scheme, a host and a port before it
 * reaches this class, so it cannot end a directive or start another.
 */
export class FrontEndDevelopmentServerPolicyWidener
{
    public static readonly displayName: string = "FrontEndDevelopmentServerPolicyWidener";

    /** The directive a browser reads for a fetch whose own directive the policy lacks. */
    private static readonly FETCH_FALLBACKS: readonly string[] = ["default-src"];

    /** The directives a browser reads for a worker, in order, when the policy has no `worker-src`. */
    private static readonly WORKER_FALLBACKS: readonly string[] = ["child-src", "script-src", "default-src"];

    private static readonly BLOB_SOURCE: string = "blob:";
    private static readonly NO_SOURCE_KEYWORD: string = "'none'";

    /**
     * `policy` with `frontEndDevelopmentServerOrigin` allowed in it, as
     * a new policy string. Directives the widening does not touch keep
     * their sources in the order they were written.
     */
    public static widen(policy: string, frontEndDevelopmentServerOrigin: string): string
    {
        const directives = FrontEndDevelopmentServerPolicyWidener.parse(policy);
        const fetchFallbacks = FrontEndDevelopmentServerPolicyWidener.FETCH_FALLBACKS;
        const socketOrigin = frontEndDevelopmentServerOrigin.replace(/^http/, "ws");
        const serverSources = [frontEndDevelopmentServerOrigin];
        const connectionSources = [frontEndDevelopmentServerOrigin, socketOrigin];
        const workerSources = [FrontEndDevelopmentServerPolicyWidener.BLOB_SOURCE];

        FrontEndDevelopmentServerPolicyWidener.allow(directives, "script-src", fetchFallbacks, serverSources);
        FrontEndDevelopmentServerPolicyWidener.allow(directives, "style-src", fetchFallbacks, serverSources);
        FrontEndDevelopmentServerPolicyWidener.allow(directives, "connect-src", fetchFallbacks, connectionSources);
        FrontEndDevelopmentServerPolicyWidener.allow(directives, "img-src", fetchFallbacks, serverSources);
        FrontEndDevelopmentServerPolicyWidener.allow(directives, "font-src", fetchFallbacks, serverSources);

        FrontEndDevelopmentServerPolicyWidener.allow(
            directives,
            "worker-src",
            FrontEndDevelopmentServerPolicyWidener.WORKER_FALLBACKS,
            workerSources
        );

        // Never made when absent: without one, the browser reads the
        // wider directive, which the origin was added to above.
        FrontEndDevelopmentServerPolicyWidener.allow(directives, "script-src-elem", [], serverSources);
        FrontEndDevelopmentServerPolicyWidener.allow(directives, "style-src-elem", [], serverSources);

        return [...directives]
            .map(([directiveName, sources]) => [directiveName, ...sources].join(" "))
            .join("; ");
    }

    /**
     * Add `addedSources` to the directive named `directiveName`. A
     * policy without that directive has it made from the first of
     * `fallbackNames` the policy does have, and is left without it when
     * it has none of them.
     */
    private static allow(
        directives: Map<string, readonly string[]>,
        directiveName: string,
        fallbackNames: readonly string[],
        addedSources: readonly string[]
    ): void
    {
        const startingName = [directiveName, ...fallbackNames].find((candidateName) => directives.has(candidateName));

        if (startingName === undefined)
        {
            return;
        }

        const keptSources = (directives.get(startingName) ?? []).filter(
            (source) => source.toLowerCase() !== FrontEndDevelopmentServerPolicyWidener.NO_SOURCE_KEYWORD
        );
        const missingSources = addedSources.filter((addedSource) => keptSources.includes(addedSource) === false);

        directives.set(directiveName, [...keptSources, ...missingSources]);
    }

    /**
     * The policy's directives by name, in the order written. A browser
     * reads the first of two directives with one name and ignores the
     * second, so the first is the one kept.
     */
    private static parse(policy: string): Map<string, readonly string[]>
    {
        const directives = new Map<string, readonly string[]>();

        for (const writtenDirective of policy.split(";"))
        {
            const [writtenName, ...sources] = writtenDirective.trim().split(/\s+/);

            if (writtenName === undefined || writtenName === "")
            {
                continue;
            }

            const directiveName = writtenName.toLowerCase();

            if (directives.has(directiveName) === false)
            {
                directives.set(directiveName, sources);
            }
        }

        return directives;
    }
}
