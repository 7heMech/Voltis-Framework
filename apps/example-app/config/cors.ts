import type { CorsConfig } from 'voltis/http';

export const corsConfig: CorsConfig = {
    origins: [
        'http://localhost:3000',
        'http://localhost:5173',
    ],
    methods: '*',
    headers: '*',
};
