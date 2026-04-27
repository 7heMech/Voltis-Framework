export const ApplicationEnvironment = {
    DEVELOPMENT: "development",
    PRODUCTION: "production",
    TEST: "test",
} as const;

export type ApplicationEnvironment = typeof ApplicationEnvironment[keyof typeof ApplicationEnvironment];
