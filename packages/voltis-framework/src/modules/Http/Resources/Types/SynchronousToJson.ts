import type { Resource } from "#voltis/modules/Http/Resources/Resource";
import type { ResourceOutput } from "#voltis/modules/Http/Resources/Types/ResourceConstructor";

/**
 * What a resource class must also be for `make()`, `collection()` and
 * `page()` to accept it: nothing more when its `toJson()` returns the
 * JSON-ready value itself, and a property no class has when the return
 * type includes a promise, so calling one of them on it is a compile
 * error whose message says why. A `toJson()` typed `any` or `unknown`
 * shows no promise, so it passes here and meets the run-time refusal.
 */
export type SynchronousToJson<ResourceType extends Resource<unknown>> =
    // Only `any` absorbs the intersection: an output typed `any` shows no promise.
    0 extends (1 & ResourceOutput<ResourceType>)
        ? unknown
        : [Extract<ResourceOutput<ResourceType>, PromiseLike<unknown>>] extends [never]
            ? unknown
            : { readonly "toJson() must return the JSON-ready value itself, not a promise": never };
