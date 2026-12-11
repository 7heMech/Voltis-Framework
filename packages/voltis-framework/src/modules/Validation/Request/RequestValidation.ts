import { ValidationDefinition } from "#voltis/modules/Validation/ValidationDefinition";

/**
 * Abstract base class for userland Form Request classes.
 *
 * A subclass declares its schema by overriding `schema()`, optionally
 * customises error messages via `messages()`, optionally maps raw field
 * paths to display names via `attributes()`, and optionally massages
 * the incoming data via `prepare()` before validation runs — the
 * contract inherited from the channel-agnostic `ValidationDefinition`
 * base it shares with the console channel's `CommandValidation`.
 *
 * Userland never calls the schema directly — the controller calls
 * `await context.request.validate(MyRequest)`, which instantiates the
 * subclass, runs `validateAgainst` with the request body, and either
 * returns the inferred validated payload or throws
 * `ValidationException` (caught by the framework's exception handler
 * chain and rendered as a 422).
 *
 * ```ts
 * export class CreateUserRequest extends RequestValidation
 * {
 *     public override schema()
 *     {
 *         return v.schema({
 *             email: v.string().required().email(),
 *             name:  v.string().required().min(2),
 *         });
 *     }
 *
 *     public override messages()
 *     {
 *         return { 'email.email': 'Please enter a valid email.' };
 *     }
 *
 *     public override attributes()
 *     {
 *         return { 'email': 'Email Address' };
 *     }
 * }
 * ```
 */
export abstract class RequestValidation extends ValidationDefinition
{
}
