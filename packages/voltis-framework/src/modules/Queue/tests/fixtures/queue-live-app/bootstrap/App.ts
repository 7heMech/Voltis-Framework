import { App } from "#voltis/modules/System/main";

/**
 * Userland composition root, shaped like a create-voltis app's
 * `bootstrap/App.ts`. The queue's control commands (`queue:start`,
 * `queue:stop`, `queue:status`, `queue:restart`) check this file and
 * `package.json` exist before they touch the queue's instance files: the
 * two are how a command knows it runs from a Voltis app's root. The
 * `voltis` command's entry, `bin/voltis.ts`, boots an application command
 * such as `queue:work` through it. The fixture's own `main.ts` constructs
 * its application directly, so it never calls this. Kernels are omitted,
 * as that `main.ts` gives its application none.
 */
export function createApplication(basePath: string): App
{
    return new App({ basePath: basePath });
}
