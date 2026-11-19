/**
 * What the `voltis()` Vite plugin is given in an application's
 * `vite.config.ts`.
 */
export type VoltisVitePluginOptions = {
    /**
     * The files a page loads by name: each a path from the application's
     * root, such as `shared/resources/main.ts`, written exactly as a
     * view's `assets()` names it. A script or a stylesheet can be an
     * entry.
     */
    readonly entries: readonly string[];

    /**
     * The address a browser reaches the development server at, such as
     * `http://localhost:5173`: a scheme, a host and a port, with no
     * path. Leave it out and it is `http://localhost` on the server's
     * port, which suits a server on the same machine as the browser, or
     * in a container that publishes the port. Set it when the browser
     * reaches the server by another name.
     */
    readonly devServerUrl?: string;
};
