import { describe, expect, test } from "bun:test";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

class FrameworkRouterStandIn
{
    public label(): string
    {
        return "stand-in-router";
    }
}

class UserlandImplementation
{
    public label(): string
    {
        return "userland";
    }
}

describe("ServiceContainer string-token collision guard", () => {
    describe("when a string token collides with a registered framework instance name", () => {
        test("container.bind rejects the colliding string token with a clear error", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(FrameworkRouterStandIn, new FrameworkRouterStandIn());

            expect(() => {
                container.bind("FrameworkRouterStandIn", UserlandImplementation);
            }).toThrow("collides with a framework-registered singleton instance");
        });

        test("container.singleton rejects the colliding string token", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(FrameworkRouterStandIn, new FrameworkRouterStandIn());

            expect(() => {
                container.singleton("FrameworkRouterStandIn", UserlandImplementation);
            }).toThrow("collides with a framework-registered singleton instance");
        });

        test("container.transient rejects the colliding string token", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(FrameworkRouterStandIn, new FrameworkRouterStandIn());

            expect(() => {
                container.transient("FrameworkRouterStandIn", UserlandImplementation);
            }).toThrow("collides with a framework-registered singleton instance");
        });

        test("container.requestScoped rejects the colliding string token", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(FrameworkRouterStandIn, new FrameworkRouterStandIn());

            expect(() => {
                container.requestScoped("FrameworkRouterStandIn", UserlandImplementation);
            }).toThrow("collides with a framework-registered singleton instance");
        });
    });

    describe("when no collision exists", () => {
        test("binding a unique string token succeeds", () => {
            const container = createTestServiceContainer();

            expect(() => {
                container.bind("UserlandInterface", UserlandImplementation);
            }).not.toThrow();
        });

        test("binding via a constructor token does not trigger the string-token guard", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(FrameworkRouterStandIn, new FrameworkRouterStandIn());

            expect(() => {
                container.singleton(UserlandImplementation, UserlandImplementation);
            }).not.toThrow();
        });
    });
});
