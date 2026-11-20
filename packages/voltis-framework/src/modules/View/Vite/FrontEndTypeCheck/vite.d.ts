/**
 * What `voltis/vite` is to an application's front-end type-check
 * (`tsconfig.resources.json`): the Vite plugin. The check reads
 * `vite.config.ts`, which runs in Vite and imports the plugin, so the
 * path is allowed there. Browser code that imports it is refused by the
 * plugin itself, as it builds and while the development server runs.
 */
export * from "../main";
