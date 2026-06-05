export const HttpScheme = {
    Http:  "http",
    Https: "https",
} as const;

export type HttpScheme = typeof HttpScheme[keyof typeof HttpScheme];
