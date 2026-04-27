declare const middlewareAliasKeyBrand: unique symbol;

export type MiddlewareAliasKey = string & { readonly [middlewareAliasKeyBrand]: void };

export function defineMiddlewareAliases<const Keys extends readonly string[]>(
    ...keys: Keys
): { readonly [Key in Keys[number]]: MiddlewareAliasKey }
{
    return Object.fromEntries(
        keys.map(key => [key, key])
    ) as { readonly [Key in Keys[number]]: MiddlewareAliasKey };
}
