/**
 * Channel-agnostic base class for **domain exceptions** — exceptions that
 * signal a business rule violation inside the Domain layer.
 *
 * Extend this class for any exception that represents a domain concern:
 * invariant violations, business rule failures, aggregate state guards,
 * etc. Domain exceptions must not carry HTTP knowledge (no status codes,
 * no imports from `voltis/http`). The translation to an HTTP response
 * happens at the `Interface/` layer via a `ControllerExceptionHandler`
 * or `HttpExceptionHandler`.
 *
 * Being a common base enables clean catch-all handler registrations:
 *
 *   { exceptions: [DomainException], handler: AuditDomainHandler }
 *
 * Accepts the standard JavaScript `{ cause }` option so lower-level
 * infrastructure errors (database, network) can be wrapped without losing
 * their original stack trace.
 *
 * Import from `voltis/exceptions`:
 *
 *   import { DomainException } from 'voltis/exceptions';
 *
 *   export class InsufficientStockException extends DomainException { ... }
 */
export class DomainException extends Error
{
    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "DomainException";
    }
}
