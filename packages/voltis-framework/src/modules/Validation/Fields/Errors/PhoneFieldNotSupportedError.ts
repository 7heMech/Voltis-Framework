/**
 * Thrown when `v.phone()` is called, or a `PhoneField` is built some
 * other way. Phone-number validation is not supported yet, and a phone
 * field that accepted any string would let an application believe its
 * phone numbers were checked when they were not, so the field refuses
 * to be built at all.
 *
 * This is a mistake in the application's code, not a failed
 * validation: it is not a `ValidationException`, so the HTTP layer
 * answers it as a server error rather than a 422.
 */
export class PhoneFieldNotSupportedError extends Error
{
    public static readonly displayName: string = "PhoneFieldNotSupportedError";

    public constructor()
    {
        super(
            "v.phone() is not supported yet: phone-number validation is planned for a future release. " +
            "Until then, validate a phone number with v.string(), a length limit with .max(), and a pattern or rule of your own."
        );
        this.name = "PhoneFieldNotSupportedError";
    }
}
