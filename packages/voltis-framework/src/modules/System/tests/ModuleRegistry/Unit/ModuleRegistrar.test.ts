import { describe, expect, test } from "bun:test";
import { ModuleRegistrar } from "@voltis/modules/System/ModuleRegistry/ModuleRegistrar";
import type { LoadedModule } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
import { MiddlewareGroupRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { MiddlewareAliasRegistry } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import { defineMiddlewareGroups } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import { defineMiddlewareAliases } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestModuleSubclass } from "@voltis/modules/Testing/Internal/System/ModuleTestHelpers";
import type { TestModuleEventsHook } from "@voltis/modules/Testing/Internal/System/ModuleTestHelpers";
import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { ListenerRegistrationWindow } from "@voltis/modules/Events/ListenerRegistrationWindow";
import { ListenerRegistry } from "@voltis/modules/Events/ListenerRegistry";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

class WebMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
}

class AuthMiddleware extends Middleware
{
    public handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse> { return next(); }
}

const TestHttpGroup = defineMiddlewareGroups("Web");
const TestAlias = defineMiddlewareAliases("auth");

describe("ModuleRegistrar", () => {
    describe("registerAll and bootAll", () => {
        test("registerAll calls register() on each loaded module exactly once, in order", () => {
            const registerCalls: string[] = [];
            const ModuleAlpha = createTestModuleSubclass({
                register: () => {
                    registerCalls.push("alpha");
                },
            });
            const ModuleBeta = createTestModuleSubclass({
                register: () => {
                    registerCalls.push("beta");
                },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts", moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            registrar.registerAll(createTestServiceContainer());

            expect(registerCalls).toEqual(["alpha", "beta"]);
        });

        test("bootAll awaits each module's boot() and runs in order", async () => {
            const bootCalls: string[] = [];
            const ModuleAlpha = createTestModuleSubclass({
                boot: async () => {
                    bootCalls.push("alpha-start");
                    await new Promise<void>((resolve) => setTimeout(resolve, 5));
                    bootCalls.push("alpha-end");
                },
            });
            const ModuleBeta = createTestModuleSubclass({
                boot: async () => {
                    bootCalls.push("beta-start");
                    await new Promise<void>((resolve) => setTimeout(resolve, 5));
                    bootCalls.push("beta-end");
                },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts", moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            await registrar.bootAll(createTestServiceContainer());

            expect(bootCalls).toEqual([
                "alpha-start",
                "alpha-end",
                "beta-start",
                "beta-end",
            ]);
        });

        test("bootAll runs after registerAll has completed on all modules (verify ordering across phases)", async () => {
            const callOrder: string[] = [];
            const ModuleAlpha = createTestModuleSubclass({
                register: () => {
                    callOrder.push("alpha-register");
                },
                boot: () => {
                    callOrder.push("alpha-boot");
                },
            });
            const ModuleBeta = createTestModuleSubclass({
                register: () => {
                    callOrder.push("beta-register");
                },
                boot: () => {
                    callOrder.push("beta-boot");
                },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts", moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            const container = createTestServiceContainer();

            registrar.registerAll(container);
            await registrar.bootAll(container);

            expect(callOrder).toEqual([
                "alpha-register",
                "beta-register",
                "alpha-boot",
                "beta-boot",
            ]);
        });

        test("moduleCount returns the number of loaded modules", () => {
            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/A.ts", moduleInstance: new (createTestModuleSubclass())() },
                { sourceFilePath: "b/B.ts", moduleInstance: new (createTestModuleSubclass())() },
                { sourceFilePath: "c/C.ts", moduleInstance: new (createTestModuleSubclass())() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);

            expect(registrar.moduleCount()).toBe(3);
        });
    });

    describe("registerMiddlewareGroups", () => {
        test("calls middleware() on each loaded module exactly once, in discovery order", () => {
            const middlewareCalls: string[] = [];

            const ModuleAlpha = createTestModuleSubclass({
                middleware: () => { middlewareCalls.push("alpha"); },
            });
            const ModuleBeta = createTestModuleSubclass({
                middleware: () => { middlewareCalls.push("beta"); },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts", moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);
            registrar.registerMiddlewareGroups(new MiddlewareGroupRegistry(), new MiddlewareAliasRegistry());

            expect(middlewareCalls).toEqual(["alpha", "beta"]);
        });

        test("passes the module's own source file path as the registrar source for collision errors", () => {
            // Alpha registers TestHttpGroup.Web from 'a/Alpha.ts'.
            // Beta also tries to register TestHttpGroup.Web — the error must name both source paths.
            const ModuleAlpha = createTestModuleSubclass({
                middleware: ({ group }) =>
                {
                    group.add(TestHttpGroup.Web, [WebMiddleware]);
                },
            });
            const ModuleBeta = createTestModuleSubclass({
                middleware: ({ group }) =>
                {
                    group.add(TestHttpGroup.Web, [AuthMiddleware]);
                },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "a/Alpha.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "b/Beta.ts",  moduleInstance: new ModuleBeta() },
            ];

            const registrar = new ModuleRegistrar(loadedModules);

            let caught: Error | null = null;

            try
            {
                registrar.registerMiddlewareGroups(new MiddlewareGroupRegistry(), new MiddlewareAliasRegistry());
            }
            catch (error)
            {
                caught = error as Error;
            }

            expect(caught).not.toBeNull();
            expect(caught!.message).toContain("a/Alpha.ts");
            expect(caught!.message).toContain("b/Beta.ts");
        });

        test("passes a fresh registrar instance to each module so source paths are isolated", () => {
            // Both modules register different group keys — no collision, each registration records
            // its own source path independently.
            const ApiGroup = defineMiddlewareGroups("Api");
            const AuthGroup = defineMiddlewareGroups("Auth");
            const groupRegistry = new MiddlewareGroupRegistry();

            const ModuleAlpha = createTestModuleSubclass({
                middleware: ({ group }) => { group.add(ApiGroup.Api, [WebMiddleware]); },
            });
            const ModuleBeta = createTestModuleSubclass({
                middleware: ({ group }) => { group.add(AuthGroup.Auth, [AuthMiddleware]); },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "modules/Api/ApiModule.ts",   moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "modules/Auth/AuthModule.ts", moduleInstance: new ModuleBeta() },
            ];

            new ModuleRegistrar(loadedModules).registerMiddlewareGroups(groupRegistry, new MiddlewareAliasRegistry());

            expect(groupRegistry.get(ApiGroup.Api)).toEqual([WebMiddleware]);
            expect(groupRegistry.get(AuthGroup.Auth)).toEqual([AuthMiddleware]);
        });

        test("alias registrations flow through the alias registrar with the correct source path", () => {
            const aliasRegistry = new MiddlewareAliasRegistry();

            const ModuleAlpha = createTestModuleSubclass({
                middleware: ({ alias }) => { alias.add(TestAlias.auth, AuthMiddleware); },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "modules/Auth/AuthModule.ts", moduleInstance: new ModuleAlpha() },
            ];

            new ModuleRegistrar(loadedModules).registerMiddlewareGroups(new MiddlewareGroupRegistry(), aliasRegistry);

            expect(aliasRegistry.get(TestAlias.auth)).toBe(AuthMiddleware);
        });

        test("duplicate alias registration across modules throws with both source paths", () => {
            const ModuleAlpha = createTestModuleSubclass({
                middleware: ({ alias }) => { alias.add(TestAlias.auth, AuthMiddleware); },
            });
            const ModuleBeta = createTestModuleSubclass({
                middleware: ({ alias }) => { alias.add(TestAlias.auth, WebMiddleware); },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "modules/Alpha/AlphaModule.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "modules/Beta/BetaModule.ts",   moduleInstance: new ModuleBeta() },
            ];

            let caught: Error | null = null;

            try
            {
                new ModuleRegistrar(loadedModules).registerMiddlewareGroups(
                    new MiddlewareGroupRegistry(),
                    new MiddlewareAliasRegistry()
                );
            }
            catch (error)
            {
                caught = error as Error;
            }

            expect(caught).not.toBeNull();
            expect(caught!.message).toContain("modules/Alpha/AlphaModule.ts");
            expect(caught!.message).toContain("modules/Beta/BetaModule.ts");
        });

        test("registering a group key with the same string value as an existing alias key throws", () => {
            // The alias is registered first, then a group with the same string value is attempted.
            const SharedKey = defineMiddlewareGroups("SharedName");
            const SharedAlias = defineMiddlewareAliases("SharedName");

            const ModuleAlpha = createTestModuleSubclass({
                middleware: ({ alias }) => { alias.add(SharedAlias.SharedName, AuthMiddleware); },
            });
            const ModuleBeta = createTestModuleSubclass({
                middleware: ({ group }) => { group.add(SharedKey.SharedName, [WebMiddleware]); },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "modules/Alpha/AlphaModule.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "modules/Beta/BetaModule.ts",   moduleInstance: new ModuleBeta() },
            ];

            let caught: Error | null = null;

            try
            {
                new ModuleRegistrar(loadedModules).registerMiddlewareGroups(
                    new MiddlewareGroupRegistry(),
                    new MiddlewareAliasRegistry()
                );
            }
            catch (error)
            {
                caught = error as Error;
            }

            expect(caught).not.toBeNull();
            expect(caught!.message).toContain("SharedName");
            expect(caught!.message).toContain("modules/Beta/BetaModule.ts");
        });

        test("registering an alias key with the same string value as an existing group key throws", () => {
            // The group is registered first, then an alias with the same string value is attempted.
            const SharedKey = defineMiddlewareGroups("SharedName");
            const SharedAlias = defineMiddlewareAliases("SharedName");

            const ModuleAlpha = createTestModuleSubclass({
                middleware: ({ group }) => { group.add(SharedKey.SharedName, [WebMiddleware]); },
            });
            const ModuleBeta = createTestModuleSubclass({
                middleware: ({ alias }) => { alias.add(SharedAlias.SharedName, AuthMiddleware); },
            });

            const loadedModules: LoadedModule[] = [
                { sourceFilePath: "modules/Alpha/AlphaModule.ts", moduleInstance: new ModuleAlpha() },
                { sourceFilePath: "modules/Beta/BetaModule.ts",   moduleInstance: new ModuleBeta() },
            ];

            let caught: Error | null = null;

            try
            {
                new ModuleRegistrar(loadedModules).registerMiddlewareGroups(
                    new MiddlewareGroupRegistry(),
                    new MiddlewareAliasRegistry()
                );
            }
            catch (error)
            {
                caught = error as Error;
            }

            expect(caught).not.toBeNull();
            expect(caught!.message).toContain("SharedName");
            expect(caught!.message).toContain("modules/Beta/BetaModule.ts");
        });
    });
});

describe("ModuleRegistrar.registerEventListeners()", () => {
    class UserRegisteredEvent extends ApplicationEvent {}

    /** A loaded module whose events() hook is `events`, at `sourceFilePath`. */
    function loadedWithEventsHook(sourceFilePath: string, events: TestModuleEventsHook): LoadedModule
    {
        const TestModule = createTestModuleSubclass({ events: events });

        return { sourceFilePath: sourceFilePath, moduleInstance: new TestModule() };
    }

    test("runs each module's events() hook once, in order, with a registrar of its own named by the module's source path", () => {
        const registry = new ListenerRegistry();
        const hookCalls: string[] = [];
        const registrar = new ModuleRegistrar([
            loadedWithEventsHook("modules/Billing/BillingModule.ts", (events) =>
            {
                hookCalls.push("billing");
                events.listen(UserRegisteredEvent, () => undefined);
            }),
            loadedWithEventsHook("modules/Users/UsersModule.ts", (events) =>
            {
                hookCalls.push("users");
                events.listen(UserRegisteredEvent, []);
            }),
        ]);

        const refusal = FailureCapture.thrown(() => registrar.registerEventListeners(new ListenerRegistrationWindow(registry)), ListenerRegistrationError);

        expect(hookCalls).toEqual(["billing", "users"]);
        expect(refusal.moduleLabel).toBe("modules/Users/UsersModule.ts");
        expect(registry.listenersFor(UserRegisteredEvent)).toHaveLength(1);
    });

    test("a module that does not override events() registers nothing", () => {
        const registry = new ListenerRegistry();
        const PlainModule = createTestModuleSubclass();

        new ModuleRegistrar([{ sourceFilePath: "modules/Plain/PlainModule.ts", moduleInstance: new PlainModule() }])
            .registerEventListeners(new ListenerRegistrationWindow(registry));

        expect(registry.listenerClasses()).toEqual([]);
        expect(registry.hasListeners(UserRegisteredEvent)).toBe(false);
    });

    test("an events() hook that returns a promise is refused as async-events-hook, naming the module, and no later hook runs", async () => {
        const hookCalls: string[] = [];
        const registrar = new ModuleRegistrar([
            loadedWithEventsHook("modules/Users/UsersModule.ts", async () =>
            {
                hookCalls.push("users");
            }),
            loadedWithEventsHook("modules/Teams/TeamsModule.ts", () =>
            {
                hookCalls.push("teams");
            }),
        ]);

        const refusal = FailureCapture.thrown(
            () => registrar.registerEventListeners(new ListenerRegistrationWindow(new ListenerRegistry())),
            ListenerRegistrationError
        );

        expect(refusal.reason).toBe("async-events-hook");
        expect(refusal.moduleLabel).toBe("modules/Users/UsersModule.ts");
        expect(refusal.message).toContain("its events() hook returned a promise");
        expect(hookCalls).toEqual(["users"]);
    });

    test("any thenable a hook returns counts as a promise, and a plain value returned does not", () => {
        const thenableRefusal = FailureCapture.thrown(
            () => new ModuleRegistrar([loadedWithEventsHook("modules/Users/UsersModule.ts", () => ({ then: (): undefined => undefined }))])
                .registerEventListeners(new ListenerRegistrationWindow(new ListenerRegistry())),
            ListenerRegistrationError
        );

        expect(thenableRefusal.reason).toBe("async-events-hook");
        expect(() => new ModuleRegistrar([loadedWithEventsHook("modules/Users/UsersModule.ts", () => ({ registered: 1 }))])
            .registerEventListeners(new ListenerRegistrationWindow(new ListenerRegistry()))).not.toThrow();
    });

    test("through the window a headless kernel opens, a module that registers fails with no-event-dispatcher, and one that registers nothing passes", () => {
        const registeringModule = loadedWithEventsHook("modules/Users/UsersModule.ts", (events) => events.listen(UserRegisteredEvent, () => undefined));
        const silentModule = loadedWithEventsHook("modules/Teams/TeamsModule.ts", () => undefined);

        expect(() => new ModuleRegistrar([silentModule]).registerEventListeners(ListenerRegistrationWindow.withoutDispatcher())).not.toThrow();

        const refusal = FailureCapture.thrown(
            () => new ModuleRegistrar([registeringModule]).registerEventListeners(ListenerRegistrationWindow.withoutDispatcher()),
            ListenerRegistrationError
        );

        expect([refusal.reason, refusal.moduleLabel]).toEqual(["no-event-dispatcher", "modules/Users/UsersModule.ts"]);
    });
});
