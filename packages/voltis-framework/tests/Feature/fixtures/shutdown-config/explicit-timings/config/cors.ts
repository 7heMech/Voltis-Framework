import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";

// A single loopback origin — the boot-time normaliser rejects an empty
// origin list, and no test reading this fixture exercises CORS itself.
export const corsConfig: CorsConfig = {
    origins: ["http://127.0.0.1"],
    methods: "*",
    headers: "*",
};
