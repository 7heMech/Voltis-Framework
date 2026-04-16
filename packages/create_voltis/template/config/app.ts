export const appConfig = {
    name: process.env.APP_NAME ?? '{{applicationName}}',
    environment: process.env.APP_ENV ?? 'development',
    debug: process.env.APP_DEBUG === 'true',
    // TODO: url, timezone, locale, key
};
