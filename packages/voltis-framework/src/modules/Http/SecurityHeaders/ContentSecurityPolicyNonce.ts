/**
 * One request's content security policy nonce: a random value sent in the
 * response's policy header and written on the `<script>`, `<style>` and
 * `<link>` tags the page's own templates emit, so the browser runs those
 * and nothing an attacker managed to add.
 *
 * It is made the first time something reads it and stays the same for the
 * rest of the request, so the header and every tag carry one value however
 * many times the response is finalised. A request that never reads it
 * makes none.
 */
export class ContentSecurityPolicyNonce
{
    public static readonly displayName: string = "ContentSecurityPolicyNonce";

    /** 16 bytes are 128 bits of randomness, which the CSP standard asks for at the least. */
    public static readonly BYTE_LENGTH: number = 16;

    // Null until the first read: a request that reads no nonce has none.
    private generatedValue: string | null = null;

    public get value(): string
    {
        if (this.generatedValue === null)
        {
            this.generatedValue = ContentSecurityPolicyNonce.generate();
        }

        return this.generatedValue;
    }

    /** A new nonce: random bytes from the platform's secure generator, as base64. */
    public static generate(): string
    {
        const randomBytes = crypto.getRandomValues(new Uint8Array(ContentSecurityPolicyNonce.BYTE_LENGTH));

        return Buffer.from(randomBytes).toString("base64");
    }
}
