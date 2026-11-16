import { describe, expect, test } from "bun:test";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import {
    createTestClassMetadata,
    createTestParameterMetadata,
    createTestServiceContainerWith,
} from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";
import { RuleLifetimeMismatchError } from "@voltis/modules/Validation/Registry/Errors/RuleLifetimeMismatchError";
import { RuleRegistry } from "@voltis/modules/Validation/Registry/RuleRegistry";
import { RuleResolver } from "@voltis/modules/Validation/Registry/RuleResolver";

// Regression: rules resolved with no request store even inside a request,
// so a request-scoped service a rule's constructor took was a fresh,
// empty instance rather than the request's — a rule checking the current
// storefront or unit of work silently checked against nothing.

/** Per-request state of the kind a rule might check against. */
class CurrentStorefront
{
    public currencyCode: string | null = null;
}

class StorefrontCurrencyRule implements ValidationRule<unknown>
{
    public readonly name: string = "storefrontCurrency";
    public currencyParameter: unknown = null;

    public constructor(public readonly storefront: CurrentStorefront) {}

    public configure(parameters: Record<string, unknown>): void
    {
        this.currencyParameter = parameters["currency"] ?? null;
    }

    public validate(_value: unknown, _context: ValidationContext): RuleResult
    {
        return this.storefront.currencyCode === this.currencyParameter ? true : "The :attribute is not one this store accepts.";
    }
}

/**
 * A container that scans `StorefrontCurrencyRule` — its constructor takes
 * the request-scoped `CurrentStorefront` — and a resolver with the rule
 * registered under its name.
 */
function createResolverWithStorefrontRule(): { readonly container: ServiceContainer; readonly resolver: RuleResolver }
{
    const container = createTestServiceContainerWith({
        classMetadataEntries: [
            createTestClassMetadata({
                className: "StorefrontCurrencyRule",
                constructorParameters: [
                    createTestParameterMetadata({ name: "storefront", declaredTypeName: "CurrentStorefront" }),
                ],
            }),
        ],
    });
    container.bindFactoryRequestScoped("CurrentStorefront", () => new CurrentStorefront());

    const registry = new RuleRegistry(container);
    registry.register("storefrontCurrency", StorefrontCurrencyRule);

    return { container: container, resolver: new RuleResolver(registry, container) };
}

function createRequestFrame(container: ServiceContainer): RequestScopeFrame
{
    return {
        requestScopedInstanceStore: container.createRequestScopedInstanceStore(),
        channel: RequestScopeChannel.TEST,
        channelContext: {},
        parentFrame: null,
    };
}

async function resolveStorefrontRule(resolver: RuleResolver, currencyCode: string): Promise<StorefrontCurrencyRule>
{
    const rule = await resolver.resolve("storefrontCurrency", { currency: currencyCode });

    if (rule instanceof StorefrontCurrencyRule)
    {
        return rule;
    }

    throw new Error("Expected the resolver to build a StorefrontCurrencyRule.");
}

describe("RuleResolver — request-scoped dependencies", () => {
    test("inside a request scope, a rule's request-scoped dependency is the request's own instance", async () => {
        const { container, resolver } = createResolverWithStorefrontRule();
        const requestFrame = createRequestFrame(container);
        const requestStorefront = await container.resolve<CurrentStorefront>(
            "CurrentStorefront",
            requestFrame.requestScopedInstanceStore
        );
        requestStorefront.currencyCode = "GBP";

        const rule = await RequestScope.run(requestFrame, () => resolveStorefrontRule(resolver, "GBP"));

        expect(rule.storefront).toBe(requestStorefront);
    });

    test("every rule built in one request shares that request's instance, and another request gets its own", async () => {
        const { container, resolver } = createResolverWithStorefrontRule();
        const firstRequestFrame = createRequestFrame(container);
        const secondRequestFrame = createRequestFrame(container);

        const [firstRule, secondRule] = await RequestScope.run(firstRequestFrame, () => Promise.all([
            resolveStorefrontRule(resolver, "GBP"),
            resolveStorefrontRule(resolver, "EUR"),
        ]));
        const otherRequestRule = await RequestScope.run(secondRequestFrame, () => resolveStorefrontRule(resolver, "GBP"));

        expect(secondRule).not.toBe(firstRule);
        expect(secondRule.storefront).toBe(firstRule.storefront);
        expect(otherRequestRule.storefront).not.toBe(firstRule.storefront);
    });

    test("each resolution is configured with its own parameters — the rule class itself is still built per use", async () => {
        const { container, resolver } = createResolverWithStorefrontRule();

        const [poundsRule, eurosRule] = await RequestScope.run(createRequestFrame(container), () => Promise.all([
            resolveStorefrontRule(resolver, "GBP"),
            resolveStorefrontRule(resolver, "EUR"),
        ]));

        expect(poundsRule.currencyParameter).toBe("GBP");
        expect(eurosRule.currencyParameter).toBe("EUR");
    });

    test("outside any request scope the rule still resolves, its request-scoped dependency built per call", async () => {
        const { resolver } = createResolverWithStorefrontRule();

        const firstRule = await resolveStorefrontRule(resolver, "GBP");
        const secondRule = await resolveStorefrontRule(resolver, "GBP");

        expect(firstRule.storefront).toBeInstanceOf(CurrentStorefront);
        expect(secondRule.storefront).not.toBe(firstRule.storefront);
    });

    test("a request that has ended is treated as no scope — the rule never resolves against its disposed store", async () => {
        // A callback that outlived its request still sees the frame, but
        // the frame's store is disposed; resolving against it would throw.
        const { container, resolver } = createResolverWithStorefrontRule();
        const endedRequestFrame = createRequestFrame(container);
        endedRequestFrame.requestScopedInstanceStore.dispose({ outcome: "completed" });

        const outcome = await RequestScope.run(endedRequestFrame, () => resolveStorefrontRule(resolver, "GBP")).then(
            (rule) => rule.storefront instanceof CurrentStorefront ? "resolved without a store" : "resolved something else",
            (failure: unknown) => String(failure)
        );

        expect(outcome).toBe("resolved without a store");
    });

    test("a rule class bound request-scoped after it was registered is refused at resolution, before two uses could share one configured instance", async () => {
        const { container, resolver } = createResolverWithStorefrontRule();
        container.requestScoped(StorefrontCurrencyRule, StorefrontCurrencyRule);

        const outcome = await RequestScope.run(createRequestFrame(container), () => resolveStorefrontRule(resolver, "GBP")).then(
            () => "resolved",
            (failure: unknown) => failure instanceof RuleLifetimeMismatchError ? failure.registeredLifetime : String(failure)
        );

        expect(outcome).toBe(Lifetime.REQUEST_SCOPED);
    });
});
