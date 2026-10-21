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
// session or unit of work silently checked against nothing.

/** Per-request state of the kind a rule might check against. */
class RequestSession
{
    public userId: string | null = null;
}

class OwnedByCurrentUserRule implements ValidationRule<unknown>
{
    public readonly name: string = "ownedByCurrentUser";
    public ownerParameter: unknown = null;

    public constructor(public readonly session: RequestSession) {}

    public configure(parameters: Record<string, unknown>): void
    {
        this.ownerParameter = parameters["owner"] ?? null;
    }

    public validate(_value: unknown, _context: ValidationContext): RuleResult
    {
        return this.session.userId === this.ownerParameter ? true : "The :attribute is not yours.";
    }
}

/**
 * A container that scans `OwnedByCurrentUserRule` — its constructor takes
 * the request-scoped `RequestSession` — and a resolver with the rule
 * registered under its name.
 */
function createResolverWithSessionRule(): { readonly container: ServiceContainer; readonly resolver: RuleResolver }
{
    const container = createTestServiceContainerWith({
        classMetadataEntries: [
            createTestClassMetadata({
                className: "OwnedByCurrentUserRule",
                constructorParameters: [
                    createTestParameterMetadata({ name: "session", declaredTypeName: "RequestSession" }),
                ],
            }),
        ],
    });
    container.bindFactoryRequestScoped("RequestSession", () => new RequestSession());

    const registry = new RuleRegistry(container);
    registry.register("ownedByCurrentUser", OwnedByCurrentUserRule);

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

async function resolveSessionRule(resolver: RuleResolver, owner: string): Promise<OwnedByCurrentUserRule>
{
    const rule = await resolver.resolve("ownedByCurrentUser", { owner: owner });

    if (rule instanceof OwnedByCurrentUserRule)
    {
        return rule;
    }

    throw new Error("Expected the resolver to build an OwnedByCurrentUserRule.");
}

describe("RuleResolver — request-scoped dependencies", () => {
    test("inside a request scope, a rule's request-scoped dependency is the request's own instance", async () => {
        const { container, resolver } = createResolverWithSessionRule();
        const requestFrame = createRequestFrame(container);
        const requestSession = await container.resolve<RequestSession>("RequestSession", requestFrame.requestScopedInstanceStore);
        requestSession.userId = "user-7";

        const rule = await RequestScope.run(requestFrame, () => resolveSessionRule(resolver, "user-7"));

        expect(rule.session).toBe(requestSession);
    });

    test("every rule built in one request shares that request's instance, and another request gets its own", async () => {
        const { container, resolver } = createResolverWithSessionRule();
        const firstRequestFrame = createRequestFrame(container);
        const secondRequestFrame = createRequestFrame(container);

        const [firstRule, secondRule] = await RequestScope.run(firstRequestFrame, () => Promise.all([
            resolveSessionRule(resolver, "user-7"),
            resolveSessionRule(resolver, "user-8"),
        ]));
        const otherRequestRule = await RequestScope.run(secondRequestFrame, () => resolveSessionRule(resolver, "user-7"));

        expect(secondRule).not.toBe(firstRule);
        expect(secondRule.session).toBe(firstRule.session);
        expect(otherRequestRule.session).not.toBe(firstRule.session);
    });

    test("each resolution is configured with its own parameters — the rule class itself is still built per use", async () => {
        const { container, resolver } = createResolverWithSessionRule();

        const [ownedBySeven, ownedByEight] = await RequestScope.run(createRequestFrame(container), () => Promise.all([
            resolveSessionRule(resolver, "user-7"),
            resolveSessionRule(resolver, "user-8"),
        ]));

        expect(ownedBySeven.ownerParameter).toBe("user-7");
        expect(ownedByEight.ownerParameter).toBe("user-8");
    });

    test("outside any request scope the rule still resolves, its request-scoped dependency built per call", async () => {
        const { resolver } = createResolverWithSessionRule();

        const firstRule = await resolveSessionRule(resolver, "user-7");
        const secondRule = await resolveSessionRule(resolver, "user-7");

        expect(firstRule.session).toBeInstanceOf(RequestSession);
        expect(secondRule.session).not.toBe(firstRule.session);
    });

    test("a request that has ended is treated as no scope — the rule never resolves against its disposed store", async () => {
        // A callback that outlived its request still sees the frame, but
        // the frame's store is disposed; resolving against it would throw.
        const { container, resolver } = createResolverWithSessionRule();
        const endedRequestFrame = createRequestFrame(container);
        endedRequestFrame.requestScopedInstanceStore.dispose({ outcome: "completed" });

        const outcome = await RequestScope.run(endedRequestFrame, () => resolveSessionRule(resolver, "user-7")).then(
            (rule) => rule.session instanceof RequestSession ? "resolved without a store" : "resolved something else",
            (failure: unknown) => String(failure)
        );

        expect(outcome).toBe("resolved without a store");
    });

    test("a rule class bound request-scoped after it was registered is refused at resolution, before two uses could share one configured instance", async () => {
        const { container, resolver } = createResolverWithSessionRule();
        container.requestScoped(OwnedByCurrentUserRule, OwnedByCurrentUserRule);

        const outcome = await RequestScope.run(createRequestFrame(container), () => resolveSessionRule(resolver, "user-7")).then(
            () => "resolved",
            (failure: unknown) => failure instanceof RuleLifetimeMismatchError ? failure.registeredLifetime : String(failure)
        );

        expect(outcome).toBe(Lifetime.REQUEST_SCOPED);
    });
});
