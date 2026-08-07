// Composed over `minimal-app` as `config/cors.ts`.
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";

export const corsConfig: CorsConfig = {
    origins: ["http://frontend.voltis.test"],
    methods: "*",
    headers: "*",
};
