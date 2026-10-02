import { describe, expect, test } from "bun:test";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// Regression: every `context.resolve(...)` inside one factory shared a
// single mutable stack, so sibling resolutions started together —
// `Promise.all([context.resolve(A), context.resolve(B)])` — pushed onto
// it in one order and finished in another, and the first to finish threw
// a "stack imbalance" error. That error also masked any genuine cycle in
// either branch. Each resolution now carries its own path, so siblings
// never see each other's keys.

describe("ServiceContainer — parallel context.resolve inside one factory", () => {
    test("independent dependencies resolved in parallel both resolve", async () => {
        const container = createTestServiceContainer();

        container.bindFactory("Mailer", () => ({ kind: "mailer" }));
        container.bindFactory("Clock", () => ({ kind: "clock" }));
        container.bindFactory("Notifier", async (context) => {
            const [mailer, clock] = await Promise.all([context.resolve("Mailer"), context.resolve("Clock")]);
            return { mailer: mailer, clock: clock };
        });

        const notifier = await container.resolve<{ readonly mailer: unknown; readonly clock: unknown }>("Notifier");

        expect(notifier).toEqual({ mailer: { kind: "mailer" }, clock: { kind: "clock" } });
    });

    test("a transient dependency both siblings need is built once per sibling — never mistaken for a cycle", async () => {
        // A diamond: Billing → (InvoiceMailer ∥ ReceiptMailer) → AuditClock.
        // The clock is in construction on both branches at once, which a
        // shared record of keys in progress would read as a cycle.
        const container = createTestServiceContainer();
        let clocksBuilt = 0;

        container.bindFactory("AuditClock", async () => {
            clocksBuilt += 1;
            await Promise.resolve();
            return { serial: clocksBuilt };
        });
        container.bindFactory("InvoiceMailer", async (context) => ({ clock: await context.resolve("AuditClock") }));
        container.bindFactory("ReceiptMailer", async (context) => ({ clock: await context.resolve("AuditClock") }));
        container.bindFactory("Billing", async (context) => {
            const [invoiceMailer, receiptMailer] = await Promise.all([
                context.resolve<{ readonly clock: unknown }>("InvoiceMailer"),
                context.resolve<{ readonly clock: unknown }>("ReceiptMailer"),
            ]);
            return { invoiceMailer: invoiceMailer, receiptMailer: receiptMailer };
        });

        const billing = await container.resolve<{
            readonly invoiceMailer: { readonly clock: unknown };
            readonly receiptMailer: { readonly clock: unknown };
        }>("Billing");

        expect(clocksBuilt).toBe(2);
        expect(billing.invoiceMailer.clock).not.toBe(billing.receiptMailer.clock);
    });

    test("a singleton both siblings need is built once and shared — the second sibling waits on the first's construction", async () => {
        const container = createTestServiceContainer();
        let clocksBuilt = 0;

        container.bindFactorySingleton("AuditClock", async () => {
            clocksBuilt += 1;
            await Promise.resolve();
            return { serial: clocksBuilt };
        });
        container.bindFactory("InvoiceMailer", async (context) => ({ clock: await context.resolve("AuditClock") }));
        container.bindFactory("ReceiptMailer", async (context) => ({ clock: await context.resolve("AuditClock") }));
        container.bindFactory("Billing", async (context) => {
            const [invoiceMailer, receiptMailer] = await Promise.all([
                context.resolve<{ readonly clock: unknown }>("InvoiceMailer"),
                context.resolve<{ readonly clock: unknown }>("ReceiptMailer"),
            ]);
            return { invoiceMailer: invoiceMailer, receiptMailer: receiptMailer };
        });

        const billing = await container.resolve<{
            readonly invoiceMailer: { readonly clock: unknown };
            readonly receiptMailer: { readonly clock: unknown };
        }>("Billing");

        expect(clocksBuilt).toBe(1);
        expect(billing.invoiceMailer.clock).toBe(billing.receiptMailer.clock);
    });

    test("a genuine cycle inside one parallel branch still throws, its path naming only that branch", async () => {
        // Notifier → (Mailer ∥ Escalation → Notifier). The sibling Mailer is
        // no part of the cycle, so it must not appear in the reported path.
        const container = createTestServiceContainer();

        container.bindFactory("Mailer", () => ({ kind: "mailer" }));
        container.bindFactory("Escalation", async (context) => ({ notifier: await context.resolve("Notifier") }));
        container.bindFactory("Notifier", async (context) => {
            const [mailer, escalation] = await Promise.all([context.resolve("Mailer"), context.resolve("Escalation")]);
            return { mailer: mailer, escalation: escalation };
        });

        await expect(container.resolve("Notifier")).rejects.toThrow(
            "Circular dependency detected while resolving services: " +
            "factory:string:Notifier -> factory:string:Escalation -> factory:string:Notifier"
        );
    });

    test("two parallel siblings that need each other's construction throw the cycle instead of waiting on each other", async () => {
        // Warehouse → (Inventory ∥ Orders), and the two singletons need each
        // other. Each factory parks before crossing, so both constructions are
        // in flight before either needs the other's, and the cycle sits on
        // neither branch's path alone: Inventory's branch waits on the Orders
        // construction, then the Orders branch is refused the reverse wait,
        // its path stitched through both branches of the one resolution. A
        // cycle caught on a single branch would read
        // "Warehouse -> Inventory -> Orders -> Inventory" instead. Settled
        // with a plain await, never `expect(...).rejects` — that drains the
        // event loop inside the call, so a regression leaving the two
        // constructions waiting on each other would hang the whole run
        // there instead of failing on the per-test timeout.
        const container = createTestServiceContainer();

        container.bindFactorySingleton("Inventory", async (context) => {
            await Promise.resolve();
            return { orders: await context.resolve("Orders") };
        });
        container.bindFactorySingleton("Orders", async (context) => {
            await Promise.resolve();
            return { inventory: await context.resolve("Inventory") };
        });
        container.bindFactory("Warehouse", async (context) => {
            const [inventory, orders] = await Promise.all([context.resolve("Inventory"), context.resolve("Orders")]);
            return { inventory: inventory, orders: orders };
        });

        const outcome = await container.resolve("Warehouse").then(
            () => "fulfilled",
            (failure: unknown) => String(failure)
        );

        expect(outcome).toBe(
            "Error: Circular dependency detected while resolving services: " +
            "factory:string:Warehouse -> factory:string:Orders -> factory:string:Inventory -> factory:string:Orders"
        );
    });

    test("a sibling's wait on another resolution never makes its parent's other construction look cyclic", async () => {
        // Pricing resolves (Currency ∥ Quote) in parallel; Quote needs Ledger,
        // which a concurrent resolution is constructing; and that Ledger
        // needs Currency, which Pricing's other branch is constructing. The
        // waits run Quote → Ledger → Currency, and Currency waits on nothing,
        // so this is no cycle — but a check reading every wait of Pricing's
        // whole resolution, rather than only the waits made below the
        // contested Currency construction, would refuse the Ledger's wait.
        const container = createTestServiceContainer();
        const currencyGate = Promise.withResolvers<void>();
        const ledgerGate = Promise.withResolvers<void>();
        const ledgerReachedCurrency = Promise.withResolvers<void>();

        container.bindFactorySingleton("Currency", async () => {
            await currencyGate.promise;
            return { code: "GBP" };
        });
        container.bindFactorySingleton("Ledger", async (context) => {
            await ledgerGate.promise;
            ledgerReachedCurrency.resolve();
            return { currency: await context.resolve("Currency") };
        });
        container.bindFactory("Quote", async (context) => ({ ledger: await context.resolve("Ledger") }));
        container.bindFactory("Pricing", async (context) => {
            const [currency, quote] = await Promise.all([context.resolve("Currency"), context.resolve("Quote")]);
            return { currency: currency, quote: quote };
        });

        // The Ledger's own resolution starts first and parks; Pricing's
        // branches then park on the Currency gate and on the Ledger.
        const ledgerResolution = container.resolve<{ readonly currency: unknown }>("Ledger");
        const pricingResolution = container.resolve<{
            readonly currency: unknown;
            readonly quote: { readonly ledger: unknown };
        }>("Pricing");

        // Let the Ledger cross to the Currency still under construction, and
        // only then let that construction finish.
        ledgerGate.resolve();
        await ledgerReachedCurrency.promise;
        currencyGate.resolve();

        const settledOutcomes = await Promise.allSettled([ledgerResolution, pricingResolution]);

        expect(settledOutcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);

        const ledger = await ledgerResolution;
        const pricing = await pricingResolution;

        expect(pricing.quote.ledger).toBe(ledger);
        expect(ledger.currency).toBe(pricing.currency);
    });
});
