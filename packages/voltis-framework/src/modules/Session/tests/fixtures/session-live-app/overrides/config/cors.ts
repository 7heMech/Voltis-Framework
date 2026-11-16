// Composed over `live-app` as `config/cors.ts`.
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";

// A front end on the same site as the API, calling it with credentials.
export const corsConfig: CorsConfig = {
    origins: ["http://front.example.test"],
    methods: "*",
    headers: "*",
    credentials: true,
};
