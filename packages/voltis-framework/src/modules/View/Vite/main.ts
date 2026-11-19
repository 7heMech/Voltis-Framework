// ---------------------------------------------------------------------------
// View module's Vite plugin — `voltis/vite`
// ---------------------------------------------------------------------------
//
// Imported by an application's `vite.config.ts` and run inside Vite, never
// inside the application: nothing here is part of a server's bundle. It
// needs `vite` installed, which an application with a front end has as a
// development dependency.

// The plugin, for the `plugins` list of a Vite config
export { voltis } from "@voltis/modules/View/Vite/Helpers/voltis";

// What the plugin is given
export type { VoltisVitePluginOptions } from "@voltis/modules/View/Vite/Types/VoltisVitePluginOptions";
