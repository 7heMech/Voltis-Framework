import { describe, expect, test } from "bun:test";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { RouteGroupRegistrar } from "@voltis/modules/Http/Routing/RouteGroupRegistrar";
import type { RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

type CapturedRegistration = {
    method: HttpMethod;
    path: string;
    metadata: RouteDefinitionMetadata;
};

const noopHandler: RouteHandler = () => new HttpResponse();

function createTrackingRegistrar(): {
    registrar: (method: HttpMethod, path: string, handler: RouteHandler, metadata: RouteDefinitionMetadata) => void;
    registrations: CapturedRegistration[];
}
{
    const registrations: CapturedRegistration[] = [];

    return {
        registrar: (method, path, _handler, metadata) => {
            registrations.push({ method, path, metadata });
        },
        registrations,
    };
}

describe("RouteGroupRegistrar", () => {
    describe("HTTP method registration", () => {
        test("head() registers a route with HttpMethod.HEAD", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.head("/ping", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.HEAD);
            expect(registrations[0]?.path).toBe("/ping");
        });

        test("post() registers a route with HttpMethod.POST", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.post("/users", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.POST);
            expect(registrations[0]?.path).toBe("/users");
        });

        test("put() registers a route with HttpMethod.PUT", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.put("/users/:id", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.PUT);
            expect(registrations[0]?.path).toBe("/users/:id");
        });

        test("patch() registers a route with HttpMethod.PATCH", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.patch("/users/:id", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.PATCH);
            expect(registrations[0]?.path).toBe("/users/:id");
        });

        test("delete() registers a route with HttpMethod.DELETE", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.delete("/users/:id", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.DELETE);
            expect(registrations[0]?.path).toBe("/users/:id");
        });

        test("options() registers a route with HttpMethod.OPTIONS", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.options("/users", noopHandler);

            expect(registrations).toHaveLength(1);
            expect(registrations[0]?.method).toBe(HttpMethod.OPTIONS);
            expect(registrations[0]?.path).toBe("/users");
        });
    });

    describe("prefix resolution", () => {
        test("joins the group prefix with the route path for every registered route", () => {
            const { registrar, registrations } = createTrackingRegistrar();
            const groupRegistrar = RouteGroupRegistrar.createRoot(registrar);

            groupRegistrar.group("/api", (apiGroup) => {
                apiGroup.get("/users", noopHandler);
                apiGroup.post("/users", noopHandler);
            });

            expect(registrations).toHaveLength(2);
            expect(registrations[0]?.path).toBe("/api/users");
            expect(registrations[1]?.path).toBe("/api/users");
        });
    });

    describe("name prefix merging", () => {
        test("uses only the child name when the parent has no name prefix", () => {
            // root (namePrefix: null) + group name "api" → "api"
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", name: "api" },
                (apiGroup) => {
                    apiGroup.get("/users", noopHandler);
                }
            );

            expect(registrations[0]?.metadata.namePrefix).toBe("api");
        });

        test("uses only the parent name when the child group has no name", () => {
            // parent "api" + child group with no name → "api" is inherited unchanged
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", name: "api" },
                (apiGroup) => {
                    apiGroup.group("/v1", (v1Group) => {
                        v1Group.get("/users", noopHandler);
                    });
                }
            );

            expect(registrations[0]?.metadata.namePrefix).toBe("api");
        });

        test("joins parent and child names with a dot separator when both are set", () => {
            // parent "api" + child "v1" → "api.v1"
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/api", name: "api" },
                (apiGroup) => {
                    apiGroup.group({ prefix: "/v1", name: "v1" }, (v1Group) => {
                        v1Group.get("/users", noopHandler);
                    });
                }
            );

            expect(registrations[0]?.metadata.namePrefix).toBe("api.v1");
        });
    });

    describe("domain and subdomain inheritance", () => {
        test("propagates the group domain to all routes registered within it", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/", domain: "voltis.test" },
                (domainGroup) => {
                    domainGroup.get("/health", noopHandler);
                    domainGroup.post("/health", noopHandler);
                }
            );

            expect(registrations[0]?.metadata.domain).toBe("voltis.test");
            expect(registrations[1]?.metadata.domain).toBe("voltis.test");
        });

        test("inherits the parent group domain when the nested group does not override it", () => {
            const { registrar, registrations } = createTrackingRegistrar();

            RouteGroupRegistrar.createRoot(registrar).group(
                { prefix: "/", domain: "voltis.test" },
                (domainGroup) => {
                    domainGroup.group("/api", (apiGroup) => {
                        apiGroup.get("/users", noopHandler);
                    });
                }
            );

            expect(registrations[0]?.metadata.domain).toBe("voltis.test");
        });
    });
});
