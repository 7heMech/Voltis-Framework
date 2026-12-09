import { describe, expect, test } from "bun:test";
import { RequestScopedResolutionWithoutStoreError } from "@voltis/modules/Container/Errors/RequestScopedResolutionWithoutStoreError";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import { RequestScopedTransformDependencyError } from "@voltis/modules/Http/Inputs/Transforms/Errors/RequestScopedTransformDependencyError";
import { InputTransformResolver } from "@voltis/modules/Http/Inputs/Transforms/InputTransformResolver";
import type {
    InputTransform,
    InputTransformReference,
} from "@voltis/modules/Http/Inputs/Transforms/InputTransform";

// ---------------------------------------------------------------------------
// Dummy transforms — distinct class identities used as resolution references.
// The resolver never calls apply(); it only resolves the class to an instance
// through the container and caches it. apply() is an identity passthrough.
// ---------------------------------------------------------------------------

class TrimTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class EmptyToNullTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

// A dependency a DI'd transform requires. Stands in for any userland service the
// container would inject; the transform reflects it so an injected value is observable.
class MarkerDependency
{
    public marker(): string
    {
        return "injected";
    }
}

// A transform with a REQUIRED constructor dependency. The existence of this class
// in an `InputTransformReference[]` (see the assignability describe block below) is
// the type-level proof that the reference type accepts constructors with arguments;
// the runtime cases prove the resolver hands such a reference to the container
// unchanged, so the container's normal injection supplies the dependency.
class MarkerPrefixTransform implements InputTransform
{
    private readonly dependency: MarkerDependency;

    public constructor(dependency: MarkerDependency)
    {
        this.dependency = dependency;
    }

    public apply(input: unknown): unknown
    {
        if (typeof input === "string")
        {
            return `${this.dependency.marker()}:${input}`;
        }

        return input;
    }
}

// ---------------------------------------------------------------------------
// Minimal fake container.
//
// InputTransformResolver only ever calls one method on the container —
// `await this.serviceContainer.resolve(reference)`. This stub implements that
// single method, records every reference passed to it (so call count and cache
// behaviour can be pinned exactly), and returns a stable per-reference
// instance. It is cast to ServiceContainer because no other surface is touched.
// ---------------------------------------------------------------------------

class RecordingContainer
{
    public readonly resolveCalls: InputTransformReference[] = [];
    // Records the second argument the resolver passes to `resolve` — the
    // request-scoped store. The resolver passes none, so every entry is
    // `undefined`; the process-singleton test below pins that.
    public readonly resolveStoreArgs: unknown[] = [];
    private readonly instances: Map<InputTransformReference, InputTransform>;

    public constructor()
    {
        this.instances = new Map<InputTransformReference, InputTransform>();
    }

    // A pre-seeded instance for a reference; lets a test assert the resolver
    // returns the exact object the container produced.
    public stubInstanceFor(reference: InputTransformReference, instance: InputTransform): void
    {
        this.instances.set(reference, instance);
    }

    public async resolve(
        reference: InputTransformReference,
        requestScopedInstanceStore?: unknown
    ): Promise<InputTransform>
    {
        this.resolveCalls.push(reference);
        this.resolveStoreArgs.push(requestScopedInstanceStore);

        const seeded = this.instances.get(reference);

        if (seeded !== undefined)
        {
            return seeded;
        }

        // Default: construct a fresh instance for an unseen reference and cache
        // it locally so repeated container calls for the same reference (which
        // should NOT happen once the resolver caches) would still be detectable
        // via resolveCalls rather than masked by a new object each time.
        const created = new (reference as new () => InputTransform)();
        this.instances.set(reference, created);

        return created;
    }
}

function makeResolver(container: RecordingContainer): InputTransformResolver
{
    return new InputTransformResolver(container as unknown as ServiceContainer);
}

function countResolveCallsFor(container: RecordingContainer, reference: InputTransformReference): number
{
    return container.resolveCalls.filter((called) => called === reference).length;
}

describe("InputTransformResolver", () => {
    describe("resolve — delegates to the service container", () => {
        test("returns the instance the container produced for the reference", async () => {
            const container = new RecordingContainer();
            const expectedInstance = new TrimTransform();
            container.stubInstanceFor(TrimTransform, expectedInstance);

            const resolver = makeResolver(container);
            const resolved = await resolver.resolve(TrimTransform);

            expect(resolved).toBe(expectedInstance);
        });

        test("passes the exact reference through to the container's resolve()", async () => {
            const container = new RecordingContainer();
            const resolver = makeResolver(container);

            await resolver.resolve(TrimTransform);

            // The resolver must hand the container the class identity unchanged —
            // any wrapping or substitution would break DI for transforms that
            // declare injected constructor dependencies.
            expect(container.resolveCalls[0]).toBe(TrimTransform);
        });

        test("resolve() is awaitable — the resolved value is the instance, not a Promise", async () => {
            const container = new RecordingContainer();
            const expectedInstance = new TrimTransform();
            container.stubInstanceFor(TrimTransform, expectedInstance);

            const resolver = makeResolver(container);
            const pending = resolver.resolve(TrimTransform);

            // The impl is `public async resolve(...): Promise<InputTransform>`.
            expect(pending).toBeInstanceOf(Promise);
            expect(await pending).toBe(expectedInstance);
        });
    });

    describe("resolve — caching by class identity (container consulted at most once per reference)", () => {
        test("a second resolve of the same reference returns the SAME instance", async () => {
            const container = new RecordingContainer();
            const resolver = makeResolver(container);

            const first = await resolver.resolve(TrimTransform);
            const second = await resolver.resolve(TrimTransform);

            expect(second).toBe(first);
        });

        test("a second resolve of the same reference does NOT call the container again (call count stays at 1)", async () => {
            const container = new RecordingContainer();
            const resolver = makeResolver(container);

            await resolver.resolve(TrimTransform);
            await resolver.resolve(TrimTransform);
            await resolver.resolve(TrimTransform);

            // The cache is the whole point: transforms are stateless singletons,
            // so the container must be consulted exactly once for a given class
            // no matter how many times it is resolved. Pin the cache via the
            // call count, not just instance identity.
            expect(countResolveCallsFor(container, TrimTransform)).toBe(1);
            expect(container.resolveCalls).toHaveLength(1);
        });

        test("distinct references resolve independently and each hit the container exactly once", async () => {
            const container = new RecordingContainer();
            const resolver = makeResolver(container);

            const trim = await resolver.resolve(TrimTransform);
            const emptyToNull = await resolver.resolve(EmptyToNullTransform);

            expect(trim).toBeInstanceOf(TrimTransform);
            expect(emptyToNull).toBeInstanceOf(EmptyToNullTransform);
            // Different classes are cached under different keys — one container
            // call each, and the two instances are distinct objects.
            expect(trim).not.toBe(emptyToNull);
            expect(countResolveCallsFor(container, TrimTransform)).toBe(1);
            expect(countResolveCallsFor(container, EmptyToNullTransform)).toBe(1);
            expect(container.resolveCalls).toHaveLength(2);
        });

        test("interleaved resolves of two references each consult the container only once", async () => {
            const container = new RecordingContainer();
            const resolver = makeResolver(container);

            const trimA = await resolver.resolve(TrimTransform);
            const emptyA = await resolver.resolve(EmptyToNullTransform);
            const trimB = await resolver.resolve(TrimTransform);
            const emptyB = await resolver.resolve(EmptyToNullTransform);

            // Resolving B after A's of each must still serve from cache — the
            // cache key is the class reference, unaffected by call interleaving.
            expect(trimB).toBe(trimA);
            expect(emptyB).toBe(emptyA);
            expect(countResolveCallsFor(container, TrimTransform)).toBe(1);
            expect(countResolveCallsFor(container, EmptyToNullTransform)).toBe(1);
        });

        test("the cache is per-resolver instance — a fresh resolver re-consults the container", async () => {
            const container = new RecordingContainer();

            const firstResolver = makeResolver(container);
            await firstResolver.resolve(TrimTransform);

            const secondResolver = makeResolver(container);
            await secondResolver.resolve(TrimTransform);

            // The doc contract is "cached for the resolver's lifetime", so two
            // separate resolvers do not share a cache — the container is consulted
            // once per resolver, i.e. twice in total here.
            expect(countResolveCallsFor(container, TrimTransform)).toBe(2);
        });
    });

    describe("resolve — error and edge behaviour", () => {
        test("propagates a container resolution failure to the caller", async () => {
            class ThrowingContainer
            {
                public async resolve(_reference: InputTransformReference): Promise<InputTransform>
                {
                    throw new Error("container could not resolve transform");
                }
            }

            const resolver = new InputTransformResolver(new ThrowingContainer() as unknown as ServiceContainer);

            await expect(resolver.resolve(TrimTransform)).rejects.toThrow(
                "container could not resolve transform"
            );
        });

        test("a failed resolution is not cached — a later successful resolve still reaches the container", async () => {
            let shouldThrow = true;
            const successfulInstance = new TrimTransform();

            class FlakyContainer
            {
                public readonly resolveCalls: InputTransformReference[] = [];

                public async resolve(reference: InputTransformReference): Promise<InputTransform>
                {
                    this.resolveCalls.push(reference);

                    if (shouldThrow === true)
                    {
                        throw new Error("transient resolution failure");
                    }

                    return successfulInstance;
                }
            }

            const container = new FlakyContainer();
            const resolver = new InputTransformResolver(container as unknown as ServiceContainer);

            await expect(resolver.resolve(TrimTransform)).rejects.toThrow("transient resolution failure");

            // The throw happens before the cache write, so the failure leaves no
            // poisoned cache entry; the retry must go back to the container and
            // succeed rather than serving a stale/absent value.
            shouldThrow = false;
            const resolved = await resolver.resolve(TrimTransform);

            expect(resolved).toBe(successfulInstance);
            expect(container.resolveCalls).toHaveLength(2);
        });

        test("a container that resolves to undefined is re-consulted on the next resolve (undefined is not a cache hit)", async () => {
            // The cache-hit guard is `cachedTransform !== undefined`. If the
            // container ever yields undefined, the resolver stores it but the
            // next resolve treats the slot as empty and consults the container
            // again. Pin this so the guard's exact comparison is documented and
            // a regression to a `Map.has()` check (which WOULD cache undefined)
            // is caught.
            class UndefinedContainer
            {
                public readonly resolveCalls: InputTransformReference[] = [];

                public async resolve(reference: InputTransformReference): Promise<InputTransform>
                {
                    this.resolveCalls.push(reference);

                    return undefined as unknown as InputTransform;
                }
            }

            const container = new UndefinedContainer();
            const resolver = new InputTransformResolver(container as unknown as ServiceContainer);

            const first = await resolver.resolve(TrimTransform);
            const second = await resolver.resolve(TrimTransform);

            expect(first).toBeUndefined();
            expect(second).toBeUndefined();
            // Both calls reached the container because undefined never satisfies
            // the cache-hit guard.
            expect(container.resolveCalls).toHaveLength(2);
        });
    });

    describe("transforms with injected constructor dependencies", () => {
        test("a DI'd transform class (constructor with a required dependency) is assignable to readonly InputTransformReference[], alongside no-arg transforms", () => {
            // The type-level contract. `InputTransformReference` is the
            // framework's `ServiceConstructor<InputTransform>` token, deliberately
            // bivariant in its constructor parameters, so a transform whose
            // constructor takes a service belongs in the same kernel list as the
            // no-arg built-ins. This block exists to FAIL TO COMPILE if the
            // reference type ever narrows back to `new () => InputTransform` — the
            // assignment below is the assertion; `bunx tsc --noEmit` is the gate.
            // (At runtime it is a trivial length/identity check so the case still
            // reports as a passing test.)
            const references: readonly InputTransformReference[] = [
                TrimTransform,            // no-arg
                EmptyToNullTransform,     // no-arg
                MarkerPrefixTransform,    // REQUIRED constructor dependency
            ];

            expect(references).toHaveLength(3);
            expect(references[2]).toBe(MarkerPrefixTransform);
        });

        test("the resolver hands a DI'd transform reference to the container unchanged, so the container's injection supplies the dependency", async () => {
            // The resolver does not construct transforms itself — it delegates to
            // the container, which is what makes injection possible. This pins that
            // a reference with constructor arguments is passed through verbatim: the
            // container here injects MarkerDependency (as the real dependency-map
            // path would), and the resolved instance reflects the injected service.
            // The resolver never calls `new` on the reference, so it neither needs
            // nor loses the constructor arguments.
            const injectedDependency = new MarkerDependency();
            const expectedInstance = new MarkerPrefixTransform(injectedDependency);

            const container = new RecordingContainer();
            container.stubInstanceFor(MarkerPrefixTransform, expectedInstance);

            const resolver = makeResolver(container);
            const resolved = await resolver.resolve(MarkerPrefixTransform);

            // The exact class identity reached the container — no wrapping that
            // would strip the constructor signature DI relies on.
            expect(container.resolveCalls[0]).toBe(MarkerPrefixTransform);
            // The resolved instance is the container's injected-dependency build,
            // and its behaviour reflects the dependency it was constructed with.
            expect(resolved).toBe(expectedInstance);
            expect(resolved.apply("value")).toBe("injected:value");
        });

        test("resolves a transform WITHOUT a request-scoped store — a transform is a process singleton, so an injected dependency is captured once, not re-resolved per request", async () => {
            const container = new RecordingContainer();
            const resolver = makeResolver(container);

            await resolver.resolve(MarkerPrefixTransform);

            // The resolver caches the transform for its lifetime and calls the
            // container with NO requestScopedInstanceStore, so an injected
            // dependency is resolved a single time and kept with the transform.
            // Passing a request's store would let the transform keep that
            // request's own request-scoped instances for every later request;
            // with no store, the container refuses to build one inside a
            // request, which the cases below pin. This guards against a
            // regression that threads a per-request store into transform
            // resolution.
            expect(container.resolveStoreArgs).toEqual([undefined]);
        });

        test("the container's refusal to build a request-scoped dependency is rethrown naming the transform, with the refusal kept as its cause", async () => {
            const containerRefusal = new RequestScopedResolutionWithoutStoreError({
                requestScopedLabel: "factory:string:VisitCounter",
                dependencyPath: [
                    { label: "modules/test/MarkerPrefixTransform.ts#MarkerPrefixTransform", lifetime: Lifetime.TRANSIENT },
                    { label: "factory:string:VisitCounter", lifetime: Lifetime.REQUEST_SCOPED },
                ],
            });

            class RefusingContainer
            {
                public async resolve(_reference: InputTransformReference): Promise<InputTransform>
                {
                    throw containerRefusal;
                }
            }

            const resolver = new InputTransformResolver(new RefusingContainer() as unknown as ServiceContainer);
            const failure: unknown = await resolver.resolve(MarkerPrefixTransform).then(
                () => "fulfilled",
                (rejection: unknown) => rejection
            );

            // The container's error names resolution keys and tells its reader
            // to pass a store, which the author of a transform cannot do. The
            // resolver's own error says which transform, and why a transform
            // cannot take the service at all.
            expect(failure).toBeInstanceOf(RequestScopedTransformDependencyError);

            if (!(failure instanceof RequestScopedTransformDependencyError))
            {
                throw new Error("unreachable");
            }

            expect(failure.name).toBe("RequestScopedTransformDependencyError");
            expect(failure.transformName).toBe("MarkerPrefixTransform");
            expect(failure.requestScopedLabel).toBe("factory:string:VisitCounter");
            expect(failure.cause).toBe(containerRefusal);
            expect(failure.message).toContain("Input transform 'MarkerPrefixTransform' cannot be built");
            expect(failure.message).toContain("factory:string:VisitCounter (request-scoped)");
        });

        test("only that refusal is rewrapped: any other resolution failure reaches the caller as the same error object", async () => {
            const missingBinding = new Error("No binding registered for string token 'ProfanityList'.");

            class FailingContainer
            {
                public async resolve(_reference: InputTransformReference): Promise<InputTransform>
                {
                    throw missingBinding;
                }
            }

            const resolver = new InputTransformResolver(new FailingContainer() as unknown as ServiceContainer);
            const failure: unknown = await resolver.resolve(MarkerPrefixTransform).then(
                () => "fulfilled",
                (rejection: unknown) => rejection
            );

            expect(failure).toBe(missingBinding);
        });
    });
});
