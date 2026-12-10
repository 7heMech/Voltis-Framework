// Composed over `minimal-app` as `bootstrap/App.ts` (the base carries none).
import { App } from "@voltis/modules/System/main";

/**
 * Userland composition root, shaped like a create-voltis app's
 * `bootstrap/App.ts`. The `server:*` commands look for this file and the
 * app's `package.json` before they read the server's instance files, and
 * `main.ts` builds the application through it. No kernels: the fixture
 * serves plain closure routes and scanned commands.
 */
export function createApplication(basePath: string): App
{
    return new App({ basePath: basePath });
}
