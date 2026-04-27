import type { CorsConfig } from 'voltis/http';

export const corsConfig: CorsConfig = {
    origins: [
        'http://127.0.0.1:80',
    ],
    methods: '*',
    headers: '*',
};
