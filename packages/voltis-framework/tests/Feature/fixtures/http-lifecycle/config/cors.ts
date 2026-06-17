import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";

// Minimal CORS config so Application.boot()'s configureCorsFromConfig()
// passes when this http-lifecycle fixture boots.
export const corsConfig: CorsConfig = {
    origins: ["http://127.0.0.1"],
    methods: "*",
    headers: "*",
};
