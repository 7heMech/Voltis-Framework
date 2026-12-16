import type { Plugin } from "vite";

import type { VoltisVitePluginOptions } from "#voltis/modules/View/Vite/Types/VoltisVitePluginOptions";
import { VoltisVitePlugin } from "#voltis/modules/View/Vite/VoltisVitePlugin";

/**
 * The Vite plugin for a Voltis application, for the `plugins` list of
 * its `vite.config.ts`:
 *
 *   ```ts
 *   import { defineConfig } from "vite";
 *   import { voltis } from "voltis/vite";
 *
 *   export default defineConfig({
 *       plugins: [
 *           voltis({ entries: ["shared/resources/main.ts"] }),
 *       ],
 *   });
 *   ```
 *
 * It points the build at `public/build`, where the server serves it
 * from and a view's `assets()` finds it, and tells the server where the
 * development server is while that runs.
 */
export function voltis(options: VoltisVitePluginOptions): Plugin
{
    return new VoltisVitePlugin(options).toVitePlugin();
}
