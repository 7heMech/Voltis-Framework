import { describe, expect, test } from "bun:test";
import { CaptiveResolutionError } from "@voltis/modules/Container/Errors/CaptiveResolutionError";
import { ResolutionPath } from "@voltis/modules/Container/ResolutionPath";
import type { InFlightResolution } from "@voltis/modules/Container/Types/InFlightResolution";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";

// The cycle and wait cases descend into transient keys: the lifetime no
// lifetime rule applies to, so they pin the path's bookkeeping alone.
// The capture cases at the end are where lifetimes matter.

/** A construction `owningPath` has in flight, as the resolver records it. */
function inFlightConstructionAt(owningPath: ResolutionPath): InFlightResolution
{
    return {
        settlement: Promise.resolve(),
        originatingPath: owningPath,
    };
}

/**
 * The capture error a descent throws — failing the test when it throws
 * nothing, or something else.
 */
function captureRefusal(descend: () => unknown): CaptiveResolutionError
{
    try
    {
        descend();
    }
    catch (thrown)
    {
        if (thrown instanceof CaptiveResolutionError)
        {
            return thrown;
        }

        throw new Error(`Expected a CaptiveResolutionError, but the descent threw: ${String(thrown)}`);
    }

    throw new Error("Expected a CaptiveResolutionError, but the descent was allowed.");
}

describe("ResolutionPath", () => {
    describe("descending into keys", () => {
        test("distinct keys descend freely, each into a child position of its own", () => {
            const rootPath = ResolutionPath.startResolution();

            expect(() => rootPath.descendInto("Alpha", Lifetime.TRANSIENT).descendInto("Beta", Lifetime.TRANSIENT).descendInto("Gamma", Lifetime.TRANSIENT)).not.toThrow();
        });

        test("descending into a key already under construction on the path throws, naming the path", () => {
            const userServicePath = ResolutionPath.startResolution().descendInto("UserService", Lifetime.TRANSIENT);

            expect(() => userServicePath.descendInto("UserService", Lifetime.TRANSIENT)).toThrow(
                "Circular dependency detected while resolving services: UserService -> UserService"
            );
        });

        test("a multi-step cycle reports the full path", () => {
            const pathToC = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT).descendInto("B", Lifetime.TRANSIENT).descendInto("C", Lifetime.TRANSIENT);

            expect(() => pathToC.descendInto("A", Lifetime.TRANSIENT)).toThrow(
                "Circular dependency detected while resolving services: A -> B -> C -> A"
            );
        });

        test("sibling branches never see each other's keys — the same key may be under construction on both at once", () => {
            // Billing → (InvoiceMailer ∥ ReceiptMailer) → AuditClock: a diamond,
            // not a cycle, however the two branches interleave.
            const billingPath = ResolutionPath.startResolution().descendInto("Billing", Lifetime.TRANSIENT);
            const invoiceMailerPath = billingPath.descendInto("InvoiceMailer", Lifetime.TRANSIENT);
            const receiptMailerPath = billingPath.descendInto("ReceiptMailer", Lifetime.TRANSIENT);

            invoiceMailerPath.descendInto("AuditClock", Lifetime.TRANSIENT);

            expect(() => receiptMailerPath.descendInto("AuditClock", Lifetime.TRANSIENT)).not.toThrow();
        });

        test("keys match exactly — one differing only by case, or merely containing another, is a different key", () => {
            const mailerPath = ResolutionPath.startResolution().descendInto("factory:string:Mailer", Lifetime.TRANSIENT);

            expect(() => mailerPath.descendInto("factory:string:mailer", Lifetime.TRANSIENT)).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:Mailer2", Lifetime.TRANSIENT)).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:Mail", Lifetime.TRANSIENT)).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:", Lifetime.TRANSIENT)).not.toThrow();
            expect(() => mailerPath.descendInto("factory:string:Mailer", Lifetime.TRANSIENT)).toThrow(
                "Circular dependency detected while resolving services: factory:string:Mailer -> factory:string:Mailer"
            );
        });

        test("a key counts only while its construction is running — once settled, a position below it may descend into it again", () => {
            const appPath = ResolutionPath.startResolution().descendInto("App", Lifetime.TRANSIENT);
            const pluginPath = appPath.descendInto("Plugin", Lifetime.TRANSIENT);

            expect(() => pluginPath.descendInto("App", Lifetime.TRANSIENT)).toThrow(
                "Circular dependency detected while resolving services: App -> Plugin -> App"
            );

            appPath.markConstructionSettled();

            expect(() => pluginPath.descendInto("App", Lifetime.TRANSIENT)).not.toThrow();

            // Only the settled construction is released: Plugin is still
            // running, and its refusal still names the whole path it came by.
            expect(() => pluginPath.descendInto("Plugin", Lifetime.TRANSIENT)).toThrow(
                "Circular dependency detected while resolving services: App -> Plugin -> Plugin"
            );
        });

        test("descending leaves the parent untouched — it can descend into the same key again", () => {
            const parentPath = ResolutionPath.startResolution().descendInto("Notifier", Lifetime.TRANSIENT);

            parentPath.descendInto("Mailer", Lifetime.TRANSIENT);

            expect(() => parentPath.descendInto("Mailer", Lifetime.TRANSIENT)).not.toThrow();
        });
    });

    describe("waiting on another position's in-flight construction", () => {
        // A resolution descends into a key before it finds that key in flight
        // elsewhere, so every waiter below waits from the position it
        // descended into for the contested key.

        test("a wait on a construction whose owner is waiting on nothing is allowed", () => {
            const constructingPath = ResolutionPath.startResolution().descendInto("Mailer", Lifetime.TRANSIENT);
            const waitingPath = ResolutionPath.startResolution().descendInto("Mailer", Lifetime.TRANSIENT);

            expect(() => waitingPath.beginWaitingOn(inFlightConstructionAt(constructingPath))).not.toThrow();
        });

        test("a wait that closes a cycle between two resolutions throws, with the path stitched across both", () => {
            // X constructs A and waits on B, which Y is constructing; Y,
            // constructing B, now needs A. Neither path holds the cycle alone.
            const pathXA = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT);
            const pathYB = ResolutionPath.startResolution().descendInto("B", Lifetime.TRANSIENT);
            pathXA.descendInto("B", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYB));

            expect(() => pathYB.descendInto("A", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: B -> A -> B"
            );
        });

        test("a cycle that closes through a third resolution is refused, with the full path through all three", () => {
            // X waits on Y's B, Y waits on Z's C, and Z now needs X's A.
            const pathXA = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT);
            const pathYB = ResolutionPath.startResolution().descendInto("B", Lifetime.TRANSIENT);
            const pathZC = ResolutionPath.startResolution().descendInto("C", Lifetime.TRANSIENT);
            pathXA.descendInto("B", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYB));
            pathYB.descendInto("C", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathZC));

            expect(() => pathZC.descendInto("A", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: C -> A -> B -> C"
            );
        });

        test("waiting on a resolution that waits on a third, unrelated one is allowed — only a path back to the waiter is a cycle", () => {
            const pathXA = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT);
            const pathYB = ResolutionPath.startResolution().descendInto("B", Lifetime.TRANSIENT);
            const pathZC = ResolutionPath.startResolution().descendInto("C", Lifetime.TRANSIENT);
            pathYB.descendInto("C", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathZC));

            expect(() => pathXA.descendInto("B", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYB))).not.toThrow();
        });

        test("once a position stops waiting, the reverse wait no longer closes a cycle", () => {
            const pathXA = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT);
            const pathYB = ResolutionPath.startResolution().descendInto("B", Lifetime.TRANSIENT);
            const pathXAB = pathXA.descendInto("B", Lifetime.TRANSIENT);
            pathXAB.beginWaitingOn(inFlightConstructionAt(pathYB));
            pathXAB.endWaitingOn();

            expect(() => pathYB.descendInto("A", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXA))).not.toThrow();
        });

        test("a refused wait is never recorded — it cannot make a later, legitimate wait look cyclic", () => {
            const pathXA = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT);
            const pathYB = ResolutionPath.startResolution().descendInto("B", Lifetime.TRANSIENT);
            const pathXAB = pathXA.descendInto("B", Lifetime.TRANSIENT);
            pathXAB.beginWaitingOn(inFlightConstructionAt(pathYB));

            expect(() => pathYB.descendInto("A", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: B -> A -> B"
            );

            // X's wait settles and a fresh branch of X waits on Y's B. Y's
            // refused wait never happened, so nothing below B waits on X.
            pathXAB.endWaitingOn();

            expect(() => pathXA.descendInto("C", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYB))).not.toThrow();
        });

        test("every wait below the contested construction is followed — a dead end does not hide the wait that closes the cycle", () => {
            // Below X's A, one branch waits on Z's C (Z waits on nothing) and
            // another on Y's B; Y, constructing B, now needs X's A.
            const pathXA = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT);
            const pathYB = ResolutionPath.startResolution().descendInto("B", Lifetime.TRANSIENT);
            const pathZC = ResolutionPath.startResolution().descendInto("C", Lifetime.TRANSIENT);
            pathXA.descendInto("C", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathZC));
            pathXA.descendInto("B", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYB));

            expect(() => pathYB.descendInto("A", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXA))).toThrow(
                "Circular dependency detected while resolving services: B -> A -> B"
            );
        });

        test("a construction that has settled holds nothing up — a wait that leads back through it is allowed", () => {
            // X's A has a wait below it on Y's B, so Y's B waiting on X's A
            // would close a cycle — until X's A settles, after which whatever
            // waits on it is released at once.
            const pathXA = ResolutionPath.startResolution().descendInto("A", Lifetime.TRANSIENT);
            const pathYB = ResolutionPath.startResolution().descendInto("B", Lifetime.TRANSIENT);
            pathXA.descendInto("B", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYB));
            pathXA.markConstructionSettled();

            expect(() => pathYB.descendInto("A", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXA))).not.toThrow();
        });

        test("a wait made BELOW the contested construction closes the cycle", () => {
            // X's Currency construction itself needs Y's Ledger, and Y's Ledger
            // now needs X's Currency.
            const pathXCurrency = ResolutionPath.startResolution().descendInto("Pricing", Lifetime.TRANSIENT).descendInto("Currency", Lifetime.TRANSIENT);
            const pathYLedger = ResolutionPath.startResolution().descendInto("Ledger", Lifetime.TRANSIENT);
            pathXCurrency.descendInto("Ledger", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYLedger));

            expect(() => pathYLedger.descendInto("Currency", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXCurrency))).toThrow(
                "Circular dependency detected while resolving services: Ledger -> Currency -> Ledger"
            );
        });

        test("the same wait made BESIDE the contested construction, on a sibling branch, does not", () => {
            // X resolves (Currency ∥ Quote → Ledger): the wait on Y's Ledger is
            // Quote's, and Currency waits on nothing, so Y's Ledger may wait on
            // X's Currency.
            const pathXPricing = ResolutionPath.startResolution().descendInto("Pricing", Lifetime.TRANSIENT);
            const pathXCurrency = pathXPricing.descendInto("Currency", Lifetime.TRANSIENT);
            const pathYLedger = ResolutionPath.startResolution().descendInto("Ledger", Lifetime.TRANSIENT);
            pathXPricing.descendInto("Quote", Lifetime.TRANSIENT).descendInto("Ledger", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathYLedger));

            expect(() => pathYLedger.descendInto("Currency", Lifetime.TRANSIENT).beginWaitingOn(inFlightConstructionAt(pathXCurrency))).not.toThrow();
        });
    });

    describe("refusing a request-scoped key below a singleton", () => {
        test("a request-scoped key directly below a singleton under construction is refused, naming both and the path with its lifetimes", () => {
            const reportServicePath = ResolutionPath.startResolution().descendInto("ReportService", Lifetime.SINGLETON);

            const refusal = captureRefusal(() => reportServicePath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED));

            expect(refusal.singletonLabel).toBe("ReportService");
            expect(refusal.requestScopedLabel).toBe("UnitOfWork");
            expect(refusal.isSingletonUnderConstruction).toBe(true);
            expect(refusal.dependencyPath).toEqual([
                { label: "ReportService", lifetime: Lifetime.SINGLETON },
                { label: "UnitOfWork", lifetime: Lifetime.REQUEST_SCOPED },
            ]);
        });

        test("a transient between the two does not shield the capture — a transient a singleton holds lives as long as it does", () => {
            const auditTrailPath = ResolutionPath.startResolution()
                .descendInto("ReportService", Lifetime.SINGLETON)
                .descendInto("AuditTrail", Lifetime.TRANSIENT);

            const refusal = captureRefusal(() => auditTrailPath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED));

            expect(refusal.singletonLabel).toBe("ReportService");
            expect(refusal.dependencyPath.map((step) => step.label)).toEqual(["ReportService", "AuditTrail", "UnitOfWork"]);
        });

        test("the nearest singleton is named when several are on the path — it, not the one above it, holds the instance", () => {
            const exporterPath = ResolutionPath.startResolution()
                .descendInto("Dashboard", Lifetime.SINGLETON)
                .descendInto("ReportExporter", Lifetime.SINGLETON);

            const refusal = captureRefusal(() => exporterPath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED));

            expect(refusal.singletonLabel).toBe("ReportExporter");
        });

        test("a singleton whose construction has settled still refuses — a resolve below it can only come through a resolver its construction handed out", () => {
            const reportServicePath = ResolutionPath.startResolution().descendInto("ReportService", Lifetime.SINGLETON);
            reportServicePath.markConstructionSettled();

            const refusal = captureRefusal(() => reportServicePath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED));

            expect(refusal.singletonLabel).toBe("ReportService");
            expect(refusal.isSingletonUnderConstruction).toBe(false);
            expect(refusal.message).toContain("through a resolver handed out while singleton 'ReportService' was being built");
        });

        test("with no singleton on the path a request-scoped key descends freely — below a transient, another request-scoped key, or the root", () => {
            const rootPath = ResolutionPath.startResolution();

            expect(() => rootPath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED)).not.toThrow();
            expect(() => rootPath.descendInto("Controller", Lifetime.TRANSIENT).descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED)).not.toThrow();
            expect(() => rootPath.descendInto("RequestLogger", Lifetime.REQUEST_SCOPED).descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED)).not.toThrow();
        });

        test("only a request-scoped key is refused — below a singleton, transient and singleton keys descend freely", () => {
            const reportServicePath = ResolutionPath.startResolution().descendInto("ReportService", Lifetime.SINGLETON);

            expect(() => reportServicePath.descendInto("Formatter", Lifetime.TRANSIENT)).not.toThrow();
            expect(() => reportServicePath.descendInto("Clock", Lifetime.SINGLETON)).not.toThrow();
        });

        test("a singleton on a sibling branch is no ancestor — the request-scoped key beside it descends freely", () => {
            // Controller → (Mailer ∥ UnitOfWork): the singleton Mailer is a
            // dependency of the controller, not a holder of the unit of work.
            const controllerPath = ResolutionPath.startResolution().descendInto("Controller", Lifetime.TRANSIENT);
            controllerPath.descendInto("Mailer", Lifetime.SINGLETON);

            expect(() => controllerPath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED)).not.toThrow();
        });

        test("a singleton below a request-scoped key may be built, but not take a request-scoped key of its own", () => {
            const mailerPath = ResolutionPath.startResolution()
                .descendInto("RequestLogger", Lifetime.REQUEST_SCOPED)
                .descendInto("Mailer", Lifetime.SINGLETON);

            const refusal = captureRefusal(() => mailerPath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED));

            expect(refusal.singletonLabel).toBe("Mailer");
            expect(refusal.dependencyPath.map((step) => step.lifetime)).toEqual([
                Lifetime.REQUEST_SCOPED,
                Lifetime.SINGLETON,
                Lifetime.REQUEST_SCOPED,
            ]);
        });

        test("a request-scoped key that would also close a cycle is reported as the cycle — the cycle is the defect to fix first", () => {
            const mailerPath = ResolutionPath.startResolution()
                .descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED)
                .descendInto("Mailer", Lifetime.SINGLETON);

            expect(() => mailerPath.descendInto("UnitOfWork", Lifetime.REQUEST_SCOPED)).toThrow(
                "Circular dependency detected while resolving services: UnitOfWork -> Mailer -> UnitOfWork"
            );
        });
    });
});
