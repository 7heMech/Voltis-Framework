import { App } from "#voltis/modules/System/main";

/**
 * Userland composition root, shaped like a create-voltis app's
 * `bootstrap/App.ts`. The `server:*` commands assert this file exists
 * before touching the instance (it is half of the "is this a Voltis app
 * root?" check), and `main.ts` constructs the application through it.
 * Kernels are omitted — the fixture only serves plain closure routes.
 */
export function createApplication(basePath: string): App
{
    return new App({ basePath: basePath });
}
