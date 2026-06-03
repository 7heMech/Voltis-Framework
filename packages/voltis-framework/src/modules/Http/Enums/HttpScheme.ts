export const HttpScheme = {
    Http:  "http",
    Https: "https",
} as const;

export type HttpScheme = typeof HttpScheme[keyof typeof HttpScheme];

const supportedSchemes = new Set<string>(Object.values(HttpScheme));

export function isHttpScheme(value: string): value is HttpScheme
{
    return supportedSchemes.has(value);
}
