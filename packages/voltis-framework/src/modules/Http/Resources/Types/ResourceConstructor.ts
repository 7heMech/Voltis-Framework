import type { Resource } from "@voltis/modules/Http/Resources/Resource";

/** A concrete resource class, as the static methods receive it in `this`. */
export type ResourceConstructor<ResourceType> = new () => ResourceType;

/** The input a resource class shapes: its `Resource<InputType>` argument. */
export type ResourceInput<ResourceType> = ResourceType extends Resource<infer InputType> ? InputType : never;

/** The output a resource class builds: what its `toJson` returns. */
export type ResourceOutput<ResourceType extends Resource<unknown>> = ReturnType<ResourceType["toJson"]>;
