declare const middlewareGroupKeyBrand: unique symbol;

export type MiddlewareGroupKey = string & { readonly [middlewareGroupKeyBrand]: void };

export function defineMiddlewareGroups<const Keys extends readonly string[]>(
    ...keys: Keys
): { readonly [Key in Keys[number]]: MiddlewareGroupKey }
{
    return Object.fromEntries(
        keys.map(key => [key, key])
    ) as { readonly [Key in Keys[number]]: MiddlewareGroupKey };
}

export const HttpGroup = defineMiddlewareGroups('Web', 'Api', 'Auth');
