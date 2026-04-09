import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

export type RouteDefinitionMetadata = {
    readonly namePrefix: string | null;
    readonly domain: string | null;
    readonly subdomain: string | null;
};

export type RouteDefinition = {
    readonly method: HttpMethod;
    readonly path: string;
    readonly handler: RouteHandler;
    readonly name: string | null;
    readonly metadata: RouteDefinitionMetadata;
};
