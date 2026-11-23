import { describe, expect, test } from "bun:test";

import * as viteBarrel from "@voltis/modules/View/Vite/main";
import type { VoltisVitePluginOptions } from "@voltis/modules/View/Vite/main";
import { voltis } from "@voltis/modules/View/Vite/Helpers/voltis";

/**
 * `voltis/vite`, which an application's `vite.config.ts` imports: the
 * plugin and the type of its options. The plugin's class, the import
 * guard and the plugin's errors stay off it, since a config only calls
 * `voltis()`, and Vite reports what the plugin throws.
 */

// Compiled, never run: the options type has the shape a config writes.
const pluginOptions: VoltisVitePluginOptions = { entries: ["shared/resources/main.ts"], devServerUrl: "http://localhost:5173" };

describe("voltis/vite export surface", () =>
{
    test("the runtime surface is exactly the plugin: an addition or a leak fails here", () =>
    {
        expect(Object.keys(viteBarrel).sort()).toEqual(["voltis"]);
    });

    test("voltis is the very helper that makes the plugin, and takes the options type", () =>
    {
        expect(viteBarrel.voltis).toBe(voltis);
        expect(viteBarrel.voltis(pluginOptions).name).toBe("voltis");
    });
});
