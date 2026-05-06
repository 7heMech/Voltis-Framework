/**
 * Channel-agnostic base class for **application exceptions** — exceptions
 * that signal a coordination or orchestration failure inside the
 * Application layer.
 *
 * Use this for errors that are not domain rule violations (those belong
 * on `DomainException`) but are meaningful application-level failures:
 * command dispatch failures, use-case pre-condition errors, integration
 * coordination issues, etc. Application exceptions must not carry HTTP
 * knowledge (no status codes, no imports from `voltis/http`). The
 * translation to an HTTP response happens at the `Interface/` layer via
 * a `ControllerExceptionHandler` or `HttpExceptionHandler`.
 *
 * Being a common base enables clean catch-all handler registrations:
 *
 *   { exceptions: [AppException], handler: AppErrorAuditHandler }
 *
 * Accepts the standard JavaScript `{ cause }` option so lower-level
 * failures can be wrapped without losing their original stack trace.
 *
 * Import from `voltis/exceptions`:
 *
 *   import { AppException } from 'voltis/exceptions';
 *
 *   export class OrderAlreadyProcessedException extends AppException { ... }
 */
export class AppException extends Error
{
    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "AppException";
    }
}
