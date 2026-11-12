import { App } from "@voltis/modules/System/main";

// Composed in as `bootstrap/App.ts` for a case that runs the `voltis`
// command's entry, `bin/voltis.ts`, whose console bootstrap boots an app
// through this file for an application command such as `queue:work`.
export function createApplication(basePath: string): App
{
    return new App({ basePath: basePath });
}
