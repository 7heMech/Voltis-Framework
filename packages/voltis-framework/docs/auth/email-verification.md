# Email verification

An address is verified by a code: the app mails an eight-character code to it, and the signed-in user types it in. This page covers the code, the calls, and the ways an app can ask for a verified address.

---

## The code

- **Eight characters, in two groups of four,** such as `KD7M-W4PX`, from an alphabet with no `0`, `O`, `1`, `I` or `L`, so it is never misread.
- **Typed in any letter case, with or without its hyphen.**
- **It works once, for fifteen minutes,** `auth.verification.codeExpiry`, and **for five wrong tries,** `auth.verification.maxAttempts`. Tries made at the same moment take turns, so they cannot pass five between them.
- **A new code is not sent within two minutes of the last,** `auth.verification.resendAfter`. With the five tries, that keeps guessing out of reach.
- **It is stored only as a hash,** like a password, and a new code replaces the one before it.
- **It is bound to the address it was sent to,** and stops working when the account's address changes.

### Why it is typed in while signed in

A code is checked against the signed-in user's own, so verifying needs the account's session and the mailbox at once. Someone who made an account with another person's address cannot verify it without that mailbox, and a mistyped code can never verify another account.

The email can still be read on another device: the person reads the code on their phone, and types it on the computer where they are signed in.

### What the email holds

The email holds the code, and a link to the verify page, for someone who closed it. The link carries no token and proves nothing: the code is the proof. There is no link that verifies by being opened, since some mail scanners open every link in an email ([Passwords — Why a link opens a page with a button](./passwords.md#why-a-link-opens-a-page-with-a-button)).

---

## The calls

```typescript
// modules/Users/Interface/Controllers/EmailVerificationController.ts
import { EmailVerification } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { VerifyEmailRequest } from '@modules/Users/Interface/Requests/VerifyEmailRequest';
import { VerificationCodeResource } from '@modules/Users/Interface/Resources/VerificationCodeResource';

export class EmailVerificationControllerDefinition extends Controller
{
    public async send(context: Context): Promise<HttpResponse>
    {
        const sent = await EmailVerification.send(context.auth.userOrFail());

        return context.response.json({ outcome: sent.outcome });
    }

    public async codeStatus(context: Context): Promise<HttpResponse>
    {
        const codeStatus = await EmailVerification.codeStatus(context.auth.userOrFail());

        return context.response.json({ verificationCode: VerificationCodeResource.make(codeStatus) });
    }

    public async verify(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(VerifyEmailRequest);

        await EmailVerification.verify(context.auth.userOrFail(), input.code);

        return context.response.noContent();
    }
}

export const EmailVerificationController = bindController(EmailVerificationControllerDefinition);
```

Each of the routes behind these is in the web and auth groups: a code is only ever sent to, read for and checked against the signed-in user.

### `EmailVerification.send(user)`

Mails the user a new code, replacing any earlier one, and answers what it did as `outcome`, a `VerificationSendOutcome`:

| `outcome` | What happened |
|---|---|
| `VerificationSendOutcome.Requested` | A code is on its way |
| `VerificationSendOutcome.TooSoon` | A code went to the user less than `resendAfter` ago, so none was sent |
| `VerificationSendOutcome.AlreadyVerified` | The address is verified already |
| `VerificationSendOutcome.SendFailed` | The email was sent inside the call, and could not be sent. `error` says why |

`send-failed` comes only when the email is sent inside the request: with auth mail queued, a worker sends it, and a failure there shows on `codeStatus()` instead. When it does come:

- **A sign-up should not fail over it.** The account is made by then: the starter kit's sign-up goes on, and the verify page offers a new code.
- **The page says the code could not be sent,** and offers to send another at once, which is not held back by the gap.
- **`error` is for the log, never for a response.** A caller that must fail throws it, as `AuthMailNotSentError`.

It is an answer rather than a `Result` because every outcome is one a page shows, and none is a failure the caller must handle before going on.

### `EmailVerification.codeStatus(user)`

How the user's newest code stands, for the verify page: `null`, or `{ codeState, codeIssuedAt, codeExpiresAt }` with `codeState` a `VerificationCodeState`:

| `codeState` | What it means |
|---|---|
| `VerificationCodeState.Usable` | The code can still be typed in |
| `VerificationCodeState.NoLongerUsable` | It expired, or its tries are used up: a new one is needed |
| `VerificationCodeState.SendFailed` | Its email could not be sent, by the request or by a worker |

`null` means no code is waiting to be typed in: none was asked for, the address is verified, or a queue worker has not sent the code yet. So with auth mail queued and no worker running, the page cannot learn that the code is not coming; the starter kit's page says, after about ten seconds, *Not arrived? Check your spam folder, or send a new code.*

### `EmailVerification.verify(user, code)`

Checks the code, and marks the address verified. A code that does not pass throws `InvalidVerificationCodeException`, answered as a failed check of the `code` field. Its `needsNewCode` says which message it carries:

- `false`: *That code is not correct. Check it and try again.*
- `true`: *That code no longer works. Ask for a new one.*

Only the account's own user sees it, so it says plainly when a code has stopped working. An address that is verified already resolves at once. `EmailVerifiedEvent` is dispatched only when the address changed state.

---

## When to ask for a verified address

The framework forces nothing: an unverified user can sign in and use the app. Where a verified address matters is your app's choice, and these are the common ways.

### Offered after sign-up, and skippable

The starter kit's way. Sign-up goes to the verify page, which has a *Do this later* link to the app's home page, and every other page shows *Your email address isn't verified*, with a link back, until it is. Nothing is refused.

### Required straight after sign-up

Put `RequireVerifiedEmailMiddleware` on the whole auth group, and keep the routes the verify page itself uses outside it:

```typescript
// modules/Users/Interface/Routes/users.routes.ts, in registerActionRoutes()
// The verify page's own routes: a signed-in user, verified or not.
router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
{
    group.post('/action/users/email/verification-code', EmailVerificationController.send).name('users.email.send-code');
    group.post('/action/users/email/verify', EmailVerificationController.verify).name('users.email.verify');
});

// Everything else a signed-in user does needs a verified address.
router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RequireVerifiedEmailMiddleware] }, (group) =>
{
    group.post('/action/users/password/change', UserController.changePassword).name('users.password.change');
});
```

The routes left outside are the ones that send the code and check it, the code's state, the current user, and signing out. With one of them inside, the verify page would send itself round in a loop. Mark the app's pages `requiresVerifiedEmail` in their routes' `meta`, so the browser goes to the verify page before it asks for anything.

### Required only where it matters

Sign-up goes straight into the app, and the middleware sits only on the routes that need a proven address, such as payments or inviting other people ([Protecting routes — A route that needs a verified email address](./protecting-routes.md#a-route-that-needs-a-verified-email-address)).

### What each means for a page's script

A route behind `RequireVerifiedEmailMiddleware` answers a script whose user is not verified with a `403` whose code is `email_unverified`, and a browser with a redirect to `auth.pages.verifyEmail`. The browser client calls its `onEmailUnverified` on that answer, and the starter kit's sends the page to the verify page, with the page it was on as `next` ([The browser client](../frontend/client.md)).

To change where a browser is sent, change `auth.pages.verifyEmail` in `config/auth.ts`. To answer differently, write a middleware of your own that reads `context.auth.userOrFail().emailVerifiedAt`.

### What an unverified account cannot do

Whichever way is chosen, an account whose address is not verified cannot sign in with a magic link ([Magic links](./magic-links.md)). A magic link never verifies an address either: a code does, and so does setting a password with a reset or first-password link, which only the mailbox's owner can open. A password reset on it marks the address verified, since only that mailbox's owner can use the link, and signs every session out.

---

## Related

- [The starter kit](./starter-kit.md) — the verify page, its banner and its timings.
- [Protecting routes](./protecting-routes.md) — `RequireVerifiedEmailMiddleware` on a route.
- [Changing an email address](./changing-an-email-address.md) — a new address, proved by a code the same way.
- [Auth mail](./auth-mail.md) — `EmailVerificationMail`, and how the code is sent.
- [Configuration](./configuration.md) — `auth.verification` and its settings.
