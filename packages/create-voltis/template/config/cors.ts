import type { CorsConfig } from 'voltis/http';

export const corsConfig: CorsConfig = {
    // TODO (before launch): list the address your app is served from in production.
    origins: [
        'http://127.0.0.1:80',
    ],
    methods: '*',
    headers: '*',
};
