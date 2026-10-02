import { describe, expect, test } from "bun:test";
import { ResolutionPath } from "@voltis/modules/Container/ResolutionPath";
import type { InFlightResolution } from "@voltis/modules/Container/Types/InFlightResolution";

/** A construction `owningPath` has in flight, as the resolver records it. */
function inFlightConstructionAt(owningPath: ResolutionPath): InFlightResolution
{
    return {
        settlement: Promise.resolve(),
        originatingPath: owningPath,
    };
}

describe("ResolutionPath", () => {
    describe("descending into keys", () => {
        test("distinct keys descend freely, each into a child position of its own", () => {
            const rootPath = ResolutionPath.startResolution();

            expect(() => rootPath.descendInto("Alpha").descendInto("Beta").descendInto("Gamma")).not.toThrow();
        });

        test("descending into a key already under construction on the path throws, naming the path", () => {
            const userServicePath = ResolutionPath.startResolution().descendInto("UserService");

            expect(() => userServicePath.descendInto("UserService")).toThrow(
                "Circular dependency detected while resolving services: UserService -> UserService"
            );
        });

        test("a multi-step cycle reports the full path", () => {
            const pathToC = ResolutionPath.startResolution().descendInto("A").descendInto("B").descendInto("C");

            expect(() => pathToC.descendInto("A")).toThrow(
                "Circular dependency detected while resolving services: A -> B -> C -> A"
            );
        });

        test("sibling branches never see each other's keys — the same key may be under construction on both at once", () => {
            // Billing → (InvoiceMailer ∥ ReceiptMailer) → AuditClock: a diamond,
            // not a cycle, however the two branches interleave.
            const billingPath = ResolutionPath.startResolution().descendInto("Billing");
            const invoiceMailerPath = billingPath.descendInto("InvoiceMailer");
            const receiptMailerPath = billingPath.descendInto("ReceiptMailer");

            invoiceMailerPath.descendInto("AuditClock");

            expect(() => receiptMailerPath.descendInto("AuditClock")).not.toThrow();
        });

        test("keys match exactly — one differing only by case, or merely containing another, is a different key", () => {
            const mailerPath = ResolutionPath.startResolution().descendInto("factory:string:Mailer");

            expect(() => mailerPath.descendInto("factory:string:mailer")).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:Mailer2")).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:Mail")).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:")).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:Mailer")).toThrow(
                "Circular dependency detected while resolving services: factory:string:Mailer -> factory:string:Mailer"
            );
        });

        test("a key counts only while its construction is running — once settled, a position below it may descend into it again", () => {
            const appPath = ResolutionPath.startResolution().descendInto("App");
            const pluginPath = appPath.descendInto("Plugin");

            expect(() => pluginPath.descendInto("App")).toThrow(
                "Circular dependency detected while resolving services: App -> Plugin -> App"
            );

            appPath.markConstructionSettled();

            expect(() => pluginPath.descendInto("App")).not.toThrow();

            // Only the settled construction is released: Plugin is still
            // running, and its refusal still names the whole path it came by.
            expect(() => pluginPath.descendInto("Plugin")).toThrow(
                "Circular dependency detected while resolving services: App -> Plugin -> Plugin"
            );
        });

        test("descending leaves the parent untouched — it can descend into the same key again", () => {
            const parentPath = ResolutionPath.startResolution().descendInto("Notifier");

            parentPath.descendInto("Mailer");

            expect(() => parentPath.descendInto("Mailer")).not.toThrow();
        });
    });

    describe("waiting on another position's in-flight construction", () => {
        // A resolution descends into a key before it finds that key in flight
        // elsewhere, so every waiter below waits from the position it
        // descended into for the contested key.

        test("a wait on a construction whose owner is waiting on nothing is allowed", () => {
            const constructingPath = ResolutionPath.startResolution().descendInto("Mailer");
            const waitingPath = ResolutionPath.startResolution().descendInto("Mailer");

            expect(() => waitingPath.beginWaitingOn(inFlightConstructionAt(constructingPath))).not.toThrow();
        });

        test("a wait that closes a cycle between two resolutions throws, with the path stitched across both", () => {
            // X constructs A and waits on B, which Y is constructing; Y,
            // constructing B, now needs A. Neither path holds the cycle alone.
            const pathXA = ResolutionPath.startResolution().descendInto("A");
            const pathYB = ResolutionPath.startResolution().descendInto("B");
            pathXA.descendInto("B").beginWaitingOn(inFlightConstructionAt(pathYB));

            expect(() => pathYB.descendInto("A").beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: B -> A -> B"
            );
        });

        test("a cycle that closes through a third resolution is refused, with the full path through all three", () => {
            // X waits on Y's B, Y waits on Z's C, and Z now needs X's A.
            const pathXA = ResolutionPath.startResolution().descendInto("A");
            const pathYB = ResolutionPath.startResolution().descendInto("B");
            const pathZC = ResolutionPath.startResolution().descendInto("C");
            pathXA.descendInto("B").beginWaitingOn(inFlightConstructionAt(pathYB));
            pathYB.descendInto("C").beginWaitingOn(inFlightConstructionAt(pathZC));

            expect(() => pathZC.descendInto("A").beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: C -> A -> B -> C"
            );
        });

        test("waiting on a resolution that waits on a third, unrelated one is allowed — only a path back to the waiter is a cycle", () => {
            const pathXA = ResolutionPath.startResolution().descendInto("A");
            const pathYB = ResolutionPath.startResolution().descendInto("B");
            const pathZC = ResolutionPath.startResolution().descendInto("C");
            pathYB.descendInto("C").beginWaitingOn(inFlightConstructionAt(pathZC));

            expect(() => pathXA.descendInto("B").beginWaitingOn(inFlightConstructionAt(pathYB))).not.toThrow();
        });

        test("once a position stops waiting, the reverse wait no longer closes a cycle", () => {
            const pathXA = ResolutionPath.startResolution().descendInto("A");
            const pathYB = ResolutionPath.startResolution().descendInto("B");
            const pathXAB = pathXA.descendInto("B");
            pathXAB.beginWaitingOn(inFlightConstructionAt(pathYB));
            pathXAB.endWaitingOn();

            expect(() => pathYB.descendInto("A").beginWaitingOn(inFlightConstructionAt(pathXA))).not.toThrow();
        });

        test("a refused wait is never recorded — it cannot make a later, legitimate wait look cyclic", () => {
            const pathXA = ResolutionPath.startResolution().descendInto("A");
            const pathYB = ResolutionPath.startResolution().descendInto("B");
            const pathXAB = pathXA.descendInto("B");
            pathXAB.beginWaitingOn(inFlightConstructionAt(pathYB));

            expect(() => pathYB.descendInto("A").beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: B -> A -> B"
            );

            // X's wait settles and a fresh branch of X waits on Y's B. Y's
            // refused wait never happened, so nothing below B waits on X.
            pathXAB.endWaitingOn();

            expect(() => pathXA.descendInto("C").beginWaitingOn(inFlightConstructionAt(pathYB))).not.toThrow();
        });

        test("every wait below the contested construction is followed — a dead end does not hide the wait that closes the cycle", () => {
            // Below X's A, one branch waits on Z's C (Z waits on nothing) and
            // another on Y's B; Y, constructing B, now needs X's A.
            const pathXA = ResolutionPath.startResolution().descendInto("A");
            const pathYB = ResolutionPath.startResolution().descendInto("B");
            const pathZC = ResolutionPath.startResolution().descendInto("C");
            pathXA.descendInto("C").beginWaitingOn(inFlightConstructionAt(pathZC));
            pathXA.descendInto("B").beginWaitingOn(inFlightConstructionAt(pathYB));

            expect(() => pathYB.descendInto("A").beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: B -> A -> B"
            );
        });

        test("a construction that has settled holds nothing up — a wait that leads back through it is allowed", () => {
            // X's A has a wait below it on Y's B, so Y's B waiting on X's A
            // would close a cycle — until X's A settles, after which whatever
            // waits on it is released at once.
            const pathXA = ResolutionPath.startResolution().descendInto("A");
            const pathYB = ResolutionPath.startResolution().descendInto("B");
            pathXA.descendInto("B").beginWaitingOn(inFlightConstructionAt(pathYB));
            pathXA.markConstructionSettled();

            expect(() => pathYB.descendInto("A").beginWaitingOn(inFlightConstructionAt(pathXA))).not.toThrow();
        });

        test("a wait made BELOW the contested construction closes the cycle", () => {
            // X's Currency construction itself needs Y's Ledger, and Y's Ledger
            // now needs X's Currency.
            const pathXCurrency = ResolutionPath.startResolution().descendInto("Pricing").descendInto("Currency");
            const pathYLedger = ResolutionPath.startResolution().descendInto("Ledger");
            pathXCurrency.descendInto("Ledger").beginWaitingOn(inFlightConstructionAt(pathYLedger));

            expect(() => pathYLedger.descendInto("Currency").beginWaitingOn(inFlightConstructionAt(pathXCurrency))).toThrow(
                "Circular dependency detected while resolving services: Ledger -> Currency -> Ledger"
            );
        });

        test("the same wait made BESIDE the contested construction, on a sibling branch, does not", () => {
            // X resolves (Currency ∥ Quote → Ledger): the wait on Y's Ledger is
            // Quote's, and Currency waits on nothing, so Y's Ledger may wait on
            // X's Currency.
            const pathXPricing = ResolutionPath.startResolution().descendInto("Pricing");
            const pathXCurrency = pathXPricing.descendInto("Currency");
            const pathYLedger = ResolutionPath.startResolution().descendInto("Ledger");
            pathXPricing.descendInto("Quote").descendInto("Ledger").beginWaitingOn(inFlightConstructionAt(pathYLedger));

            expect(() => pathYLedger.descendInto("Currency").beginWaitingOn(inFlightConstructionAt(pathXCurrency))).not.toThrow();
        });
    });
});
