import { describe, expect, test } from "bun:test";

import { FrontEndDevelopmentServerPolicyWidener } from "#voltis/modules/Http/SecurityHeaders/FrontEndDevelopmentServerPolicyWidener";

/**
 * In development a page loads its front end from a Vite development
 * server on an origin of its own, which a policy written for production
 * does not name. The widener adds that origin to the directives that
 * decide those requests and to no other, and gives `worker-src` the
 * `blob:` source Vite's client needs while the server is restarting.
 *
 * A directive the policy lacks is made from the one the browser reads
 * in its place, so adding a source never drops one the policy allowed,
 * and a policy that does not limit a kind of request is left not
 * limiting it. The first of two directives of one name is the one a
 * browser reads, so it is the one kept.
 */

const ORIGIN = "http://localhost:5173";

function widened(policy: string, origin: string = ORIGIN): string
{
    return FrontEndDevelopmentServerPolicyWidener.widen(policy, origin);
}

function directivesOf(policy: string): readonly string[]
{
    return policy.split("; ");
}

describe("FrontEndDevelopmentServerPolicyWidener", () =>
{
    describe("each directive", () =>
    {
        test("a policy of default-src alone gains each fetch directive from it, and worker-src with blob:", () =>
        {
            expect(directivesOf(widened("default-src 'self'"))).toEqual([
                "default-src 'self'",
                `script-src 'self' ${ORIGIN}`,
                `style-src 'self' ${ORIGIN}`,
                `connect-src 'self' ${ORIGIN} ws://localhost:5173`,
                `img-src 'self' ${ORIGIN}`,
                `font-src 'self' ${ORIGIN}`,
                `worker-src 'self' ${ORIGIN} blob:`,
            ]);
        });

        test("directives the widening does not touch keep their place and their sources", () =>
        {
            const policy = widened("default-src 'self'; frame-ancestors 'none'; report-uri /csp");

            expect(directivesOf(policy).slice(0, 3)).toEqual(["default-src 'self'", "frame-ancestors 'none'", "report-uri /csp"]);
        });

        test("a directive the policy has is added to where it stands, and keeps its sources in the order written", () =>
        {
            expect(directivesOf(widened("img-src data: 'self'; default-src 'self'"))[0]).toBe(`img-src data: 'self' ${ORIGIN}`);
        });

        test("an https origin is given a wss socket", () =>
        {
            expect(widened("connect-src 'self'", "https://vite.example.test:8443")).toBe(
                "connect-src 'self' https://vite.example.test:8443 wss://vite.example.test:8443"
            );
        });

        test("an origin the directive already names is not added twice", () =>
        {
            expect(widened(`connect-src ${ORIGIN}`)).toBe(`connect-src ${ORIGIN} ws://localhost:5173`);
        });
    });

    describe("the fallbacks", () =>
    {
        test("with no default-src, a directive the policy lacks stays absent, since the policy does not limit that kind of request", () =>
        {
            expect(widened("script-src 'self'; object-src 'none'")).toBe(
                `script-src 'self' ${ORIGIN}; object-src 'none'; worker-src 'self' ${ORIGIN} blob:`
            );
        });

        test("a policy with no fetch directive at all is left as it is", () =>
        {
            expect(widened("frame-ancestors 'none'")).toBe("frame-ancestors 'none'");
        });

        test("worker-src is made from child-src first, before script-src", () =>
        {
            expect(directivesOf(widened("child-src 'self'; script-src 'none'"))).toEqual([
                "child-src 'self'",
                `script-src ${ORIGIN}`,
                "worker-src 'self' blob:",
            ]);
        });

        test("worker-src is made from script-src as widened, when there is no child-src", () =>
        {
            expect(directivesOf(widened("script-src 'self'")).at(-1)).toBe(`worker-src 'self' ${ORIGIN} blob:`);
        });

        test("a worker-src the policy has is added to and made from nothing else", () =>
        {
            expect(directivesOf(widened("worker-src 'self'; child-src https://other.example.test"))[0]).toBe("worker-src 'self' blob:");
        });
    });

    describe("'none'", () =>
    {
        test("is taken out of a directive the origin is added to, in any case, since 'none' beside a source is not a valid list", () =>
        {
            expect(directivesOf(widened("default-src 'none'; img-src 'NONE'"))).toEqual([
                "default-src 'none'",
                `img-src ${ORIGIN}`,
                `script-src ${ORIGIN}`,
                `style-src ${ORIGIN}`,
                `connect-src ${ORIGIN} ws://localhost:5173`,
                `font-src ${ORIGIN}`,
                `worker-src ${ORIGIN} blob:`,
            ]);
        });

        test("is left in a directive the widening does not touch", () =>
        {
            expect(widened("default-src 'none'")).toStartWith("default-src 'none'; ");
        });

        test("a worker-src of 'none' is given blob: alone", () =>
        {
            expect(directivesOf(widened("worker-src 'none'"))).toEqual(["worker-src blob:"]);
        });
    });

    describe("the -elem directives", () =>
    {
        test("are given the origin when the policy has them, since a browser reads one in place of the wider directive for a tag", () =>
        {
            expect(widened("script-src 'self'; script-src-elem 'self'; style-src-elem 'self'")).toBe(
                `script-src 'self' ${ORIGIN}; script-src-elem 'self' ${ORIGIN}; style-src-elem 'self' ${ORIGIN}; worker-src 'self' ${ORIGIN} blob:`
            );
        });

        test("are never made when the policy lacks them", () =>
        {
            expect(widened("default-src 'self'")).not.toContain("-elem");
        });

        test("a -elem directive of 'none' is given the origin alone", () =>
        {
            expect(directivesOf(widened("script-src 'self'; script-src-elem 'none'"))[1]).toBe(`script-src-elem ${ORIGIN}`);
        });
    });

    describe("how the policy is read", () =>
    {
        test("a directive written twice keeps the first, as a browser does, whatever the second holds", () =>
        {
            expect(widened("SCRIPT-SRC 'self';; script-src *")).toBe(`script-src 'self' ${ORIGIN}; worker-src 'self' ${ORIGIN} blob:`);
        });

        test("extra spaces and an empty directive are dropped", () =>
        {
            expect(directivesOf(widened("  default-src   'self'   ;  "))[0]).toBe("default-src 'self'");
        });

        test("the nonce placeholder passes through as one of a directive's sources", () =>
        {
            expect(directivesOf(widened("style-src 'self' 'nonce-{csp-nonce}'; default-src 'none'"))[0]).toBe(
                `style-src 'self' 'nonce-{csp-nonce}' ${ORIGIN}`
            );
        });

        test("an empty policy stays empty", () =>
        {
            expect(widened("")).toBe("");
        });
    });
});
