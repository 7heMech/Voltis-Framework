import type { LinkParameters } from "@voltis/modules/View/Types/LinkParameters";

/**
 * What a view's link helpers build URLs with. The View module declares
 * it and whoever starts the render supplies what stands behind it, so
 * the View module loads nothing of the routing system.
 */
export interface ViewUrlBuilder
{
    /**
     * The URL of the route registered under `name`, with `parameters`
     * written into its path and any left over put in its query string.
     */
    route(name: string, parameters?: LinkParameters): string;

    /** The URL of `path` within the application, with `query` merged into its query string. */
    to(path: string, query?: LinkParameters): string;
}
