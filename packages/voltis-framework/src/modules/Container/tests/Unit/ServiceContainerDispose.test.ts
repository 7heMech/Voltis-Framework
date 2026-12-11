import { describe, expect, test } from "bun:test";
import { ContainerDisposedError } from "#voltis/modules/Container/ContainerDisposedError";
import { FrameworkInstanceRegistry } from "#voltis/modules/Container/FrameworkInstanceRegistry";
import { SingletonInstanceStore } from "#voltis/modules/Container/Lifetime/SingletonInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// Resolution keys are built by DependencyResolver and are the only handle the
// singleton cache understands. A string-token factory binding caches under
// `factory:string:<token>`; a class binding with no compiled class key and no
// scanned metadata falls back to `constructor:<class name>`. Both keys are
// asserted present *before* disposal in the tests below, so a change to the key
// format fails loudly here instead of turning the post-dispose assertions into a
// vacuous "false stayed false".
const FACTORY_SINGLETON_RESOLUTION_KEY = "factory:string:HeldConnection";
const CLASS_SINGLETON_RESOLUTION_KEY = "constructor:HeldReportBuilder";

/**
 * `dispose()` exists to *release* held instances, and every public read path into
 * the singleton cache is deliberately closed the moment the container is disposed
 * — `resolve()` throws by design. The cache is therefore read straight off the
 * container's private field: there is no public surface that can witness a
 * released instance actually being released.
 */
type SingletonCacheOwner = {
    readonly singletonInstanceStore: SingletonInstanceStore;
};

function readSingletonInstanceCache(container: ServiceContainer): SingletonInstanceStore
{
    return (container as unknown as SingletonCacheOwner).singletonInstanceStore;
}

/**
 * The registry keeps three internal maps. Two are observable through
 * `findByConstructor` / `findByTypeName`; the third (`registeredTypeNameByConstructor`)
 * is diagnostics-only and is always overwritten on re-registration, so no public
 * call can prove it was released. Its entries hold strong references to every
 * framework constructor, which is exactly what shutdown is trying to drop — so the
 * entry counts are read directly.
 */
type FrameworkInstanceRegistryMaps = {
    readonly instancesByConstructor: ReadonlyMap<unknown, unknown>;
    readonly instancesByTypeName: ReadonlyMap<string, unknown>;
    readonly registeredTypeNameByConstructor: ReadonlyMap<unknown, string>;
};

type FrameworkInstanceRegistryEntryCounts = {
    readonly instancesByConstructor: number;
    readonly instancesByTypeName: number;
    readonly registeredTypeNameByConstructor: number;
};

function readRegistryEntryCounts(registry: FrameworkInstanceRegistry): FrameworkInstanceRegistryEntryCounts
{
    const internalMaps = registry as unknown as FrameworkInstanceRegistryMaps;

    return {
        instancesByConstructor: internalMaps.instancesByConstructor.size,
        instancesByTypeName: internalMaps.instancesByTypeName.size,
        registeredTypeNameByConstructor: internalMaps.registeredTypeNameByConstructor.size,
    };
}

async function captureThrownError(action: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await action();
    }
    catch (thrownError)
    {
        return thrownError;
    }

    throw new Error("Expected the action to throw, but it completed successfully.");
}

function captureSynchronouslyThrownError(action: () => unknown): unknown
{
    try
    {
        action();
    }
    catch (thrownError)
    {
        return thrownError;
    }

    throw new Error("Expected the action to throw, but it completed successfully.");
}

function readErrorMessage(thrownError: unknown): string
{
    if (thrownError instanceof Error)
    {
        return thrownError.message;
    }

    throw new Error(`Expected an Error instance but received: ${String(thrownError)}`);
}

type ResolutionGate = {
    readonly waitForOpen: Promise<void>;
    readonly open: () => void;
};

function createResolutionGate(): ResolutionGate
{
    let openGate: () => void = () => {};
    const waitForOpen = new Promise<void>((resolveGate) => {
        openGate = resolveGate;
    });

    return {
        waitForOpen: waitForOpen,
        open: () => openGate(),
    };
}

class HeldReportBuilder
{
    public describe(): string
    {
        return "report-builder";
    }
}

class HeldFrameworkClock
{
    public now(): string
    {
        return "frozen";
    }
}

class AnotherHeldFrameworkClock
{
    public now(): string
    {
        return "also-frozen";
    }
}

class UserlandServiceStandIn
{
    public identify(): string
    {
        return "userland";
    }
}

describe("ServiceContainer disposal", () => {
    describe("dispose() releases every held service instance", () => {
        test("a resolved singleton is dropped from the singleton instance cache", async () => {
            const container = createTestServiceContainer();
            container.singleton(HeldReportBuilder, HeldReportBuilder);
            container.bindFactorySingleton("HeldConnection", () => ({ marker: "connection" }));

            const reportBuilder = await container.resolve(HeldReportBuilder);
            await container.resolve("HeldConnection");

            const singletonInstanceCache = readSingletonInstanceCache(container);

            expect(singletonInstanceCache.has(CLASS_SINGLETON_RESOLUTION_KEY)).toBe(true);
            expect(singletonInstanceCache.has(FACTORY_SINGLETON_RESOLUTION_KEY)).toBe(true);

            container.dispose();

            expect(singletonInstanceCache.has(CLASS_SINGLETON_RESOLUTION_KEY)).toBe(false);
            expect(singletonInstanceCache.has(FACTORY_SINGLETON_RESOLUTION_KEY)).toBe(false);
            expect(singletonInstanceCache.get(CLASS_SINGLETON_RESOLUTION_KEY)).toBeUndefined();

            // Disposal releases the container's hold on an instance; it does not
            // damage a reference the application is already using.
            expect(reportBuilder.describe()).toBe("report-builder");
        });

        test("a framework-registered singleton is no longer findable by constructor or by type name", () => {
            const container = createTestServiceContainer();
            container.registerFrameworkSingleton(HeldFrameworkClock, new HeldFrameworkClock(), "HeldFrameworkClock");

            expect(container.has(HeldFrameworkClock)).toBe(true);
            expect(container.has("HeldFrameworkClock")).toBe(true);

            container.dispose();

            expect(container.has(HeldFrameworkClock)).toBe(false);
            expect(container.has("HeldFrameworkClock")).toBe(false);
        });

        test("disposing a container that never resolved anything completes and still marks it disposed", () => {
            const container = createTestServiceContainer();

            expect(() => container.dispose()).not.toThrow();
            expect(container.isDisposed).toBe(true);
        });
    });

    describe("isDisposed and idempotence", () => {
        test("isDisposed is false on a fresh container and true once dispose() has run", () => {
            const container = createTestServiceContainer();

            expect(container.isDisposed).toBe(false);

            container.dispose();

            expect(container.isDisposed).toBe(true);
        });

        test("calling dispose() twice is safe — the second call neither throws nor un-releases anything", async () => {
            const container = createTestServiceContainer();
            container.bindFactorySingleton("HeldConnection", () => ({ marker: "connection" }));
            await container.resolve("HeldConnection");

            const singletonInstanceCache = readSingletonInstanceCache(container);
            container.dispose();

            expect(() => container.dispose()).not.toThrow();
            expect(container.isDisposed).toBe(true);
            expect(singletonInstanceCache.has(FACTORY_SINGLETON_RESOLUTION_KEY)).toBe(false);
        });
    });

    describe("guarded entry points reject once the container is disposed", () => {
        test("resolve() rejects with ContainerDisposedError naming the attempted action 'resolve a service'", async () => {
            const container = createTestServiceContainer();
            container.bind("UserlandInterface", UserlandServiceStandIn);
            container.dispose();

            const thrownError = await captureThrownError(() => container.resolve("UserlandInterface"));

            expect(thrownError).toBeInstanceOf(ContainerDisposedError);
            expect(readErrorMessage(thrownError)).toContain("Cannot resolve a service on a disposed service container");
        });

        test("createRequestScopedInstanceStore() throws ContainerDisposedError naming the attempted action 'open a request scope'", () => {
            const container = createTestServiceContainer();
            container.dispose();

            const thrownError = captureSynchronouslyThrownError(() => container.createRequestScopedInstanceStore());

            expect(thrownError).toBeInstanceOf(ContainerDisposedError);
            expect(readErrorMessage(thrownError)).toContain("Cannot open a request scope on a disposed service container");
        });

        test("loadConstructorByClassKey() rejects with ContainerDisposedError naming the attempted action 'load a constructor by class key'", async () => {
            const container = createTestServiceContainer();
            container.dispose();

            const thrownError = await captureThrownError(
                () => container.loadConstructorByClassKey("modules/Billing/InvoiceService.ts#InvoiceService")
            );

            expect(thrownError).toBeInstanceOf(ContainerDisposedError);
            expect(readErrorMessage(thrownError)).toContain(
                "Cannot load a constructor by class key on a disposed service container"
            );
        });

        test("getInvocationParameterResolver() throws ContainerDisposedError naming the attempted action 'resolve invocation parameters' — the entry point every controller action and console command dispatch takes", () => {
            const container = createTestServiceContainer();
            container.dispose();

            const thrownError = captureSynchronouslyThrownError(() => container.getInvocationParameterResolver());

            expect(thrownError).toBeInstanceOf(ContainerDisposedError);
            expect(readErrorMessage(thrownError)).toContain(
                "Cannot resolve invocation parameters on a disposed service container"
            );
        });

        test("the two guards report different attempted actions, so the error names what was actually attempted", async () => {
            const container = createTestServiceContainer();
            container.dispose();

            const resolveMessage = readErrorMessage(
                await captureThrownError(() => container.resolve("AnythingAtAll"))
            );
            const requestScopeMessage = readErrorMessage(
                captureSynchronouslyThrownError(() => container.createRequestScopedInstanceStore())
            );

            expect(resolveMessage).not.toBe(requestScopeMessage);
            expect(resolveMessage).toContain("resolve a service");
            expect(resolveMessage).not.toContain("open a request scope");
            expect(requestScopeMessage).toContain("open a request scope");
            expect(requestScopeMessage).not.toContain("resolve a service");
        });

        test("resolve() fails on the disposal guard rather than on binding lookup — for both a surviving registration and an unknown token", async () => {
            const container = createTestServiceContainer();
            container.bindFactorySingleton("HeldConnection", () => ({ marker: "connection" }));
            container.dispose();

            const registeredTokenMessage = readErrorMessage(
                await captureThrownError(() => container.resolve("HeldConnection"))
            );
            const unknownTokenMessage = readErrorMessage(
                await captureThrownError(() => container.resolve("NeverRegisteredToken"))
            );

            // The guard runs before the resolver sees the token at all: a token that
            // was never registered must NOT produce the resolver's missing-binding
            // error, and a surviving registration must NOT run its factory.
            expect(registeredTokenMessage).toContain("disposed service container");
            expect(unknownTokenMessage).toContain("disposed service container");
            expect(unknownTokenMessage).not.toContain("No binding registered for string token");
        });

        test("resolve() rejects with the disposal guard whether or not a request-scoped store is supplied", async () => {
            const container = createTestServiceContainer();
            container.bindFactoryRequestScoped("RequestLogger", () => ({ marker: "logger" }));

            const requestScopedInstanceStore = container.createRequestScopedInstanceStore();
            container.dispose();

            const thrownError = await captureThrownError(
                () => container.resolve("RequestLogger", requestScopedInstanceStore)
            );

            expect(thrownError).toBeInstanceOf(ContainerDisposedError);
            expect(readErrorMessage(thrownError)).toContain("resolve a service");
        });
    });

    describe("registrations survive disposal — they are recipes, not resources", () => {
        test("has() still reports userland class bindings, userland factory bindings and framework factory registrations", () => {
            const container = createTestServiceContainer();
            container.bind("UserlandInterface", UserlandServiceStandIn);
            container.bindFactorySingleton("HeldConnection", () => ({ marker: "connection" }));
            container.registerFrameworkSingletonFactory(
                HeldFrameworkClock,
                () => new HeldFrameworkClock(),
                "HeldFrameworkClock"
            );

            container.dispose();

            expect(container.has("UserlandInterface")).toBe(true);
            expect(container.has("HeldConnection")).toBe(true);
            expect(container.has("HeldFrameworkClock")).toBe(true);
            expect(container.has(HeldFrameworkClock)).toBe(true);
            // The contrast that makes the above meaningful: framework *instances* are
            // released by dispose(), framework *factory registrations* are not.
            expect(container.has("NeverRegisteredToken")).toBe(false);
        });
    });

    describe("request scopes opened before disposal", () => {
        test("a request-scoped store obtained before dispose() keeps working after it", () => {
            const container = createTestServiceContainer();
            const requestScopedInstanceStore = container.createRequestScopedInstanceStore();
            const perRequestInstance = { marker: "per-request" };

            container.dispose();

            requestScopedInstanceStore.set("factory:string:RequestLogger", perRequestInstance);

            expect(requestScopedInstanceStore.has("factory:string:RequestLogger")).toBe(true);
            expect(requestScopedInstanceStore.get("factory:string:RequestLogger")).toBe(perRequestInstance);
        });

        test("such a store is still disposed on its own terms — its own store error fires, not ContainerDisposedError", () => {
            const container = createTestServiceContainer();
            const requestScopedInstanceStore = container.createRequestScopedInstanceStore();

            container.dispose();
            requestScopedInstanceStore.dispose({ outcome: "completed" });

            const thrownError = captureSynchronouslyThrownError(
                () => requestScopedInstanceStore.get("factory:string:RequestLogger")
            );

            expect(thrownError).not.toBeInstanceOf(ContainerDisposedError);
            expect(readErrorMessage(thrownError)).toContain(
                "Cannot use a request-scoped instance store after it has been disposed"
            );
        });
    });

    describe("adversarial cases", () => {
        test("dispose() racing an in-flight resolution lets that resolution finish, but its write-back is discarded — the released cache is never repopulated", async () => {
            const container = createTestServiceContainer();
            const factoryGate = createResolutionGate();

            container.bindFactorySingleton("HeldConnection", async () => {
                await factoryGate.waitForOpen;
                return { marker: "connection" };
            });

            const inFlightResolution = container.resolve<{ readonly marker: string }>("HeldConnection");

            container.dispose();
            factoryGate.open();

            expect((await inFlightResolution).marker).toBe("connection");
            expect(container.isDisposed).toBe(true);

            // The caller got its instance, but the disposed store discarded the
            // settle-time write-back: a container reporting isDisposed must not
            // quietly hold a live service. (The key format is pinned as present
            // pre-dispose by the release tests above, so this false cannot go
            // vacuously green on a key-format change.)
            expect(readSingletonInstanceCache(container).has(FACTORY_SINGLETON_RESOLUTION_KEY)).toBe(false);

            const thrownError = await captureThrownError(() => container.resolve("HeldConnection"));

            expect(thrownError).toBeInstanceOf(ContainerDisposedError);
        });

        test("a factory straddling dispose() cannot pull NEW services through context.resolve — the mid-flight sub-resolution fails loud with ContainerDisposedError", async () => {
            // The complement of the write-back case above: an in-flight
            // resolution may FINISH the work it already has, but the
            // factory-context resolve is guarded like every other entry
            // point — recipes survive disposal, so an unguarded resolve
            // here would quietly rebuild services the shutdown sequence
            // just released.
            const container = createTestServiceContainer();
            const factoryGate = createResolutionGate();
            let subResolutionError: unknown = null;

            container.bindFactory("LateDependency", () => ({ marker: "late" }));
            container.bindFactorySingleton("HeldConnection", async (context) => {
                await factoryGate.waitForOpen;

                try
                {
                    await context.resolve("LateDependency");
                }
                catch (resolveError)
                {
                    subResolutionError = resolveError;
                    throw resolveError;
                }

                return { marker: "connection" };
            });

            const inFlightOutcome = container.resolve("HeldConnection").then(
                () => null,
                (resolutionError: unknown) => resolutionError
            );

            container.dispose();
            factoryGate.open();

            // The guard fired INSIDE the factory, and the same error is what
            // the original caller's in-flight resolution settles with.
            expect(await inFlightOutcome).toBeInstanceOf(ContainerDisposedError);
            expect(subResolutionError).toBeInstanceOf(ContainerDisposedError);
        });

        test("registration fails loud on a disposed container — dispose() cleared the collision guards' backing state, so accepting a late registration would disarm them", async () => {
            const container = createTestServiceContainer();
            container.dispose();

            // Registering on a torn-down container is a programmer error,
            // and dispose() wiped the framework-instance registry the
            // duplicate/collision guards read — an accepted registration
            // here would create a container where has() answers true but
            // resolve() throws. Every registration family is guarded:
            // userland bindings, factory bindings, and both framework
            // registration shapes.
            const bindError = await captureThrownError(async () => {
                container.bind("LateUserlandInterface", UserlandServiceStandIn);
            });
            const frameworkSingletonError = await captureThrownError(async () => {
                container.registerFrameworkSingleton(
                    HeldFrameworkClock,
                    new HeldFrameworkClock(),
                    "HeldFrameworkClock"
                );
            });
            const factoryBindingError = await captureThrownError(async () => {
                container.bindFactory("LateFactoryInterface", () => new UserlandServiceStandIn());
            });
            const frameworkFactoryError = await captureThrownError(async () => {
                container.registerFrameworkSingletonFactory(
                    HeldFrameworkClock,
                    () => new HeldFrameworkClock(),
                    "HeldFrameworkClock"
                );
            });

            expect(bindError).toBeInstanceOf(ContainerDisposedError);
            expect((bindError as ContainerDisposedError).message).toContain("register a binding");
            expect(frameworkSingletonError).toBeInstanceOf(ContainerDisposedError);
            expect((frameworkSingletonError as ContainerDisposedError).message).toContain("register a framework singleton");
            expect(factoryBindingError).toBeInstanceOf(ContainerDisposedError);
            expect((factoryBindingError as ContainerDisposedError).message).toContain("register a factory binding");
            expect(frameworkFactoryError).toBeInstanceOf(ContainerDisposedError);
            expect((frameworkFactoryError as ContainerDisposedError).message).toContain("register a framework factory");

            // Nothing was accepted: the rejected registrations left no trace.
            expect(container.has("LateUserlandInterface")).toBe(false);
            expect(container.has("HeldFrameworkClock")).toBe(false);
        });
    });

    describe("ContainerDisposedError", () => {
        test("is an Error subclass carrying its class name on both name and displayName (readable after minification)", () => {
            const error = new ContainerDisposedError("resolve a service");

            expect(error).toBeInstanceOf(Error);
            expect(error.name).toBe("ContainerDisposedError");
            expect(ContainerDisposedError.displayName).toBe("ContainerDisposedError");
        });

        test("embeds the attempted action in the message and explains that instances were released", () => {
            const error = new ContainerDisposedError("open a request scope");

            expect(error.message).toBe(
                "Cannot open a request scope on a disposed service container — " +
                "the application has shut down and its service instances have been released."
            );
        });
    });
});

describe("SingletonInstanceStore.dispose()", () => {
    // The keys a real container caches under are arbitrary strings assembled from
    // class keys, factory tokens and class names, so the store must treat every
    // string as opaque data. These probe the string domain the store is exposed to:
    // the empty key, keys that name Object.prototype members, a control character,
    // an astral-plane character, and the two Unicode spellings of "e-acute".
    const HAZARDOUS_RESOLUTION_KEYS: readonly string[] = [
        "",
        "__proto__",
        "constructor",
        "modules/Billing/InvoiceService.ts#InvoiceService",
        "factory:string:Alpha",
        "Service\x00Suffix",
        "Emoji\u{1F642}Service",
        "\u00E9Service",   // precomposed U+00E9
        "e\u0301Service",  // decomposed: "e" + U+0301 combining acute
    ];

    function storeInstanceForEachKey(store: SingletonInstanceStore): ReadonlyMap<string, object>
    {
        const instancesByKey = new Map<string, object>();

        for (const resolutionKey of HAZARDOUS_RESOLUTION_KEYS)
        {
            const instance = { cachedUnder: resolutionKey };
            instancesByKey.set(resolutionKey, instance);
            store.set(resolutionKey, instance);
        }

        return instancesByKey;
    }

    test("removes every previously stored key, including keys that collide with Object.prototype members", () => {
        const store = new SingletonInstanceStore();
        const instancesByKey = storeInstanceForEachKey(store);

        // Guard the escapes against silent drift: the control-character key really
        // holds U+0000, and the emoji key really is a surrogate pair.
        expect("Service\x00Suffix".charCodeAt(7)).toBe(0);
        expect("Emoji\u{1F642}Service".length).toBe(14);

        for (const resolutionKey of HAZARDOUS_RESOLUTION_KEYS)
        {
            expect(store.has(resolutionKey)).toBe(true);
            expect(store.get(resolutionKey)).toBe(instancesByKey.get(resolutionKey));
        }

        // The two spellings of "e-acute" are distinct strings — the store must not
        // normalise them onto one another.
        expect(store.get("\u00E9Service")).not.toBe(store.get("e\u0301Service"));

        store.dispose();

        for (const resolutionKey of HAZARDOUS_RESOLUTION_KEYS)
        {
            expect(store.has(resolutionKey)).toBe(false);
            expect(store.get(resolutionKey)).toBeUndefined();
        }
    });

    test("removes an entry whose cached value is undefined — has() flips to false, proving the entry itself is gone", () => {
        const store = new SingletonInstanceStore();
        store.set("factory:string:ProducesUndefined", undefined);

        // get() cannot distinguish "stored undefined" from "absent", so has() is the
        // only signal that says whether dispose() actually removed the entry.
        expect(store.has("factory:string:ProducesUndefined")).toBe(true);
        expect(store.get("factory:string:ProducesUndefined")).toBeUndefined();

        store.dispose();

        expect(store.has("factory:string:ProducesUndefined")).toBe(false);
    });

    test("disposal is terminal — a write after dispose() is discarded, never stored", () => {
        // Dispose exists to release held instances for collection; accepting a
        // write afterwards would let a resolution that was in flight across the
        // dispose resurrect the cache. The write must vanish: not stored, not
        // an error (the in-flight resolution is allowed to settle cleanly).
        const store = new SingletonInstanceStore();
        const preDisposalInstance = { generation: 1 };

        store.set("constructor:AuthService", preDisposalInstance);
        expect(store.get("constructor:AuthService")).toBe(preDisposalInstance);

        store.dispose();
        store.set("constructor:AuthService", { generation: 2 });

        expect(store.has("constructor:AuthService")).toBe(false);
        expect(store.get("constructor:AuthService")).toBeUndefined();
    });

    test("disposing an empty store, and disposing twice, are both no-ops", () => {
        const store = new SingletonInstanceStore();

        expect(() => store.dispose()).not.toThrow();

        store.set("constructor:AuthService", { generation: 1 });

        // The first dispose already sealed the store, so this set() was
        // discarded and the second dispose has nothing left to release.
        expect(() => store.dispose()).not.toThrow();
        expect(store.has("constructor:AuthService")).toBe(false);
    });
});

describe("FrameworkInstanceRegistry.clear()", () => {
    test("drops every registered instance from both the constructor and the type-name lookup", () => {
        const registry = new FrameworkInstanceRegistry();
        registry.register(HeldFrameworkClock, new HeldFrameworkClock(), "HeldFrameworkClock");
        registry.register(AnotherHeldFrameworkClock, new AnotherHeldFrameworkClock(), "AnotherHeldFrameworkClock");

        registry.clear();

        expect(registry.hasConstructor(HeldFrameworkClock)).toBe(false);
        expect(registry.hasConstructor(AnotherHeldFrameworkClock)).toBe(false);
        expect(registry.hasTypeName("HeldFrameworkClock")).toBe(false);
        expect(registry.hasTypeName("AnotherHeldFrameworkClock")).toBe(false);
        expect(registry.findByConstructor(HeldFrameworkClock)).toBeUndefined();
        expect(registry.findByTypeName("HeldFrameworkClock")).toBeUndefined();
    });

    test("releases the type-name lookup — after clear() a different constructor may take a previously-registered type name", () => {
        const registry = new FrameworkInstanceRegistry();
        registry.register(HeldFrameworkClock, new HeldFrameworkClock(), "SharedTypeName");

        registry.clear();

        // With the type-name map still populated this registration would be rejected
        // by the "already registered under the type name" guard.
        const replacementInstance = new AnotherHeldFrameworkClock();
        registry.register(AnotherHeldFrameworkClock, replacementInstance, "SharedTypeName");

        expect(registry.findByTypeName("SharedTypeName")).toBe(replacementInstance);
        expect(registry.hasConstructor(HeldFrameworkClock)).toBe(false);
    });

    test("releases the constructor lookup — after clear() the same constructor may be registered again under a new type name", () => {
        const registry = new FrameworkInstanceRegistry();
        registry.register(HeldFrameworkClock, new HeldFrameworkClock(), "OriginalTypeName");

        registry.clear();

        // With the constructor map still populated this registration would be rejected
        // by the "already has an instance registered for this constructor" guard.
        const rebootedInstance = new HeldFrameworkClock();
        registry.register(HeldFrameworkClock, rebootedInstance, "RebootedTypeName");

        expect(registry.findByConstructor(HeldFrameworkClock)).toBe(rebootedInstance);
        expect(registry.findByTypeName("RebootedTypeName")).toBe(rebootedInstance);
        expect(registry.findByTypeName("OriginalTypeName")).toBeUndefined();
    });

    test("empties the diagnostic type-name-by-constructor map too, so no framework constructor stays referenced", () => {
        const registry = new FrameworkInstanceRegistry();
        registry.register(HeldFrameworkClock, new HeldFrameworkClock(), "HeldFrameworkClock");
        registry.register(AnotherHeldFrameworkClock, new AnotherHeldFrameworkClock(), "AnotherHeldFrameworkClock");

        expect(readRegistryEntryCounts(registry)).toEqual({
            instancesByConstructor: 2,
            instancesByTypeName: 2,
            registeredTypeNameByConstructor: 2,
        });

        registry.clear();

        expect(readRegistryEntryCounts(registry)).toEqual({
            instancesByConstructor: 0,
            instancesByTypeName: 0,
            registeredTypeNameByConstructor: 0,
        });
    });

    test("clearing an empty registry, and clearing twice, are both no-ops", () => {
        const registry = new FrameworkInstanceRegistry();

        expect(() => registry.clear()).not.toThrow();

        registry.register(HeldFrameworkClock, new HeldFrameworkClock(), "HeldFrameworkClock");
        registry.clear();

        expect(() => registry.clear()).not.toThrow();
        expect(registry.hasTypeName("HeldFrameworkClock")).toBe(false);
    });
});
