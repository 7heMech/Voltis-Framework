import type { LinkOptions } from "@voltis/modules/View/Types/LinkOptions";
import type { LinkParameters } from "@voltis/modules/View/Types/LinkParameters";

/**
 * What a view's link helpers build URLs with. The View module declares
 * it and whoever starts the render supplies what stands behind it, so
 * the View module loads nothing of the routing system.
 *
 * The helpers always pass `options` with `absolute` set: `false` asks for
 * the URL's path and query alone, and `true` for a full URL.
 */
export interface ViewUrlBuilder
{
    /**
     * The URL of the route registered under `name`, with `parameters`
     * written into its path and any left over put in its query string.
     */
    route(name: string, parameters: LinkParameters | undefined, options: Required<LinkOptions>): string;

    /** The URL of `path` within the application, with `query` merged into its query string. */
    to(path: string, query: LinkParameters | undefined, options: Required<LinkOptions>): string;
}
