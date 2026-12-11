import type { CorsConfig } from "#voltis/modules/Http/Cors/Types/CorsConfig";

/**
 * Minimal CORS config so Application.boot()'s configureCorsFromConfig()
 * passes — the console fixture never serves HTTP, but the key floor is
 * validated on every boot regardless of channel.
 */
export const corsConfig: CorsConfig = {
    origins: ["http://127.0.0.1"],
    methods: "*",
    headers: "*",
};
