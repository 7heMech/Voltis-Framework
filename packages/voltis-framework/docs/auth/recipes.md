# Recipes

Worked answers to questions that come up once real people sign in: keeping robots off the public forms, reacting to repeated failed sign-ins, not saying which addresses have accounts, and caching public pages on a site where people sign in.

---

## A robot check on the public forms

Nothing in Voltis limits yet how often a form is used ([Not here yet](./not-here-yet.md)). What auth holds to on its own is one code or link email of a kind per account per `resendAfter`, two minutes by default, so one inbox cannot be flooded. What it does not hold back is many accounts, many sign-ups, and repeated sign-in attempts, each of which costs a password check.

Until it does, put a robot check, such as Cloudflare Turnstile, in front of the forms anyone can send: signing in, signing up, asking for a reset link or a magic link, asking for a verification code again, and asking for a change of address and its code again. The page shows the check's widget and sends its token with the form; a middleware of your app's own checks the token before the route runs:

```typescript
// shared/Interface/Middleware/VerifyRobotCheckMiddleware.ts
import { config } from 'voltis/config';
import { ForbiddenException, Middleware } from 'voltis/http';
import type { Context, HttpResponse, MiddlewareNext } from 'voltis/http';
import { v } from 'voltis/validation';

export class VerifyRobotCheckMiddleware extends Middleware
{
    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const token = await context.request.body.as('robotCheckToken', v.string().required().max(2048));
        const answer = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                secret: config.getOrFail<string>('services.turnstile.secretKey'),
                response: token,
                remoteip: context.request.clientIp(),
            }),
            signal: AbortSignal.timeout(10_000),
        });
        const verdict = await answer.json() as { readonly success?: unknown };

        if (verdict.success !== true)
        {
            throw new ForbiddenException('Please complete the check and try again.');
        }

        return next();
    }
}
```

```typescript
// modules/Users/Interface/Routes/users.routes.ts, in registerActionRoutes()
group.post('/action/users/sign-in', SignInController.signIn)
    .middleware(RequireGuestMiddleware, VerifyRobotCheckMiddleware)
    .name('users.sign-in');
```

- **The secret key is a setting of your app's own,** declared in `env.schema.ts` and read into a `config/` file, here `services.turnstile.secretKey`, never written in code.
- **The check runs after the CSRF check,** since a route's own middleware runs after its groups', so a request from another site is refused before anything is sent to the check's service.
- **A token works once,** so a page that is refused by the server asks the widget for a new one before it sends the form again.
- **The content security policy must allow the widget.** The starter policy in `config/http.ts` loads scripts and frames only from the app's own address, so add `https://challenges.cloudflare.com` to `script-src` and to a `frame-src` directive ([Security response headers — Content-Security-Policy](../core-concepts/http/security-headers.md#content-security-policy)).
- **`remoteip` is the visitor's address only when the app trusts its proxy.** Behind a proxy or Cloudflare, set `TRUSTED_PROXIES`, or every check names the proxy's address ([HTTPS and TLS](../deployment/https-and-tls.md)).

---

## Acting on repeated failed sign-ins

Every failed sign-in dispatches `SignInFailedEvent`, with the address that was typed, the user's id when the address has an account, and the reason. A listener of your own counts them, and the sign-in route asks for a robot check, or refuses for a while, once an address has failed too often:

```typescript
// modules/Accounts/Application/Listeners/RecordFailedSignIn.ts
import type { SignInFailedEvent } from 'voltis/auth';

import { Listener } from '@shared/Application/Listeners/Listener';
import type { FailedSignInsInterface } from '@modules/Accounts/Application/Contracts/FailedSignInsInterface';

export class RecordFailedSignIn extends Listener
{
    public constructor(private readonly failedSignIns: FailedSignInsInterface)
    {
        super();
    }

    public async handle(event: SignInFailedEvent): Promise<void>
    {
        if (event.emailAddress !== null)
        {
            await this.failedSignIns.record(event.emailAddress);
        }
    }
}
```

`FailedSignInsInterface` is a contract of your app's own, over a table that keeps each failure's address and time. A middleware on the sign-in route reads the count for the address being tried, and asks for the robot check above only once it passes a limit, such as five in fifteen minutes, so most people never see it.

- **The listener runs inside the sign-in,** so a slow one slows every failed sign-in down: keep it to one quick write.
- **The address the event carries is personal data:** keep it no longer than the count needs, and never log it. Auth's own record of a failed sign-in never holds it.
- **Count by address, not by user,** so an attempt on an address with no account counts too.

---

## Hiding whether an address has an account

A sign-in, a request for a reset link and a request for a magic link already answer the same for every address. Sign-up does not: an address that is taken is answered as a failed check of the `email` field, so anyone can learn whether an address has an account by trying to sign up with it.

A sign-up that answers the same either way cannot sign the visitor in, since that would differ too. It makes the account with no password, and mails the address a link to set one; an address that is taken is mailed a notice instead:

```typescript
// modules/Users/Interface/Requests/QuietSignUpRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class QuietSignUpRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            email:     v.string().required().email().max(254),
            firstName: v.string().required().min(1).max(80),
            lastName:  v.string().required().min(1).max(80),
        });
    }
}
```

```typescript
// modules/Users/Interface/Controllers/QuietSignUpController.ts
import { Auth, EmailTakenException, Passwords } from 'voltis/auth';
import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { Mail } from 'voltis/mail';

import { SignUpAttemptMail } from '@modules/Users/Application/Mail/SignUpAttemptMail';
import { QuietSignUpRequest } from '@modules/Users/Interface/Requests/QuietSignUpRequest';

export class QuietSignUpControllerDefinition extends Controller
{
    public async signUp(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(QuietSignUpRequest);

        try
        {
            const user = await Auth.createUser({ email: input.email, firstName: input.firstName, lastName: input.lastName });

            await Passwords.sendFirstPasswordLink(user.id);
        }
        catch (signUpFailure)
        {
            if (signUpFailure instanceof EmailTakenException === false)
            {
                throw signUpFailure;
            }

            await Mail.to(input.email).queue(SignUpAttemptMail, {});
        }

        return context.response.json({ message: 'Check your email to finish signing up.' }, HttpStatus.ACCEPTED);
    }
}

export const QuietSignUpController = bindController(QuietSignUpControllerDefinition);
```

- **The person finishes in their mailbox:** the first-password link sets their password, verifies their address, and lets them sign in. Someone who typed another person's address only sends that person an email.
- **Both paths queue one email,** so they answer in about the same time. Send auth mail by a queue worker, as production should, or the path that sends the link would wait for the mail server.
- **A change of address says an address is taken too.** Only a signed-in user can ask for one, after their password is checked, which is a far smaller window than a public form.

---

## A public page cached at a CDN

A CDN can store a page and hand it to every visitor, which a news site wants for its articles. It must never store a page made for one visitor, so every response of a route in the web group is private: the signed-in user is loaded there, and the response may show them ([Caching](../core-concepts/http/caching.md)).

So a page you want a CDN to store goes **outside the web group**, the same for every visitor, and its script asks a route in the web group who is signed in, and fills that in:

```typescript
// modules/News/Interface/Controllers/ArticleController.ts
import { CacheControl, Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import type { ArticleReadModelInterface } from '@modules/News/Application/Contracts/ArticleReadModelInterface';
import { ArticleView } from '@modules/News/Interface/Views/ArticleView';

export class ArticleControllerDefinition extends Controller
{
    public constructor(private readonly articles: ArticleReadModelInterface)
    {
        super();
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const slug = await context.request.paramAs('slug', v.string().required());
        const article = await this.articles.findBySlugOrFail(slug);

        return context.response
            .view(ArticleView, { article })
            .cacheControl(CacheControl.public().maxAge(300));
    }
}

export const ArticleController = bindController(ArticleControllerDefinition);
```

```typescript
// modules/News/resources/accountBar.ts
import type { CurrentUserJson } from '@modules/Users/Interface/Resources/CurrentUserJson';
import { client } from '@shared/resources/client';

export async function showWhoIsSignedIn(accountBar: HTMLElement): Promise<void>
{
    const { data } = await client.get<CurrentUserJson>('/data/users/me');

    accountBar.textContent = data.user === null ? 'Sign in' : `Signed in as ${ data.user.firstName }`;
}
```

- **The article's route is outside every group,** so it has no session and loads no user, and its `public` header stands. Register it with no middleware group.
- **`/data/users/me` is in the web group,** and its answer is private, so the CDN never stores it. The starter kit already has it.
- **What cannot be done:** write the signed-in user's name into the article's HTML on the server and still cache the page. A response that shows one visitor's name is that visitor's, and the framework narrows it to private, with a warning, whatever its code declared.

---

## Related

- [Security](./security.md) — the risks these recipes answer.
- [Events](./events.md) — `SignInFailedEvent`.
- [Creating and deleting users](./creating-and-deleting-users.md) — `Auth.createUser()`, and first-password links.
- [Caching](../core-concepts/http/caching.md) — what makes a response private, and caching at a CDN.
- [Middleware](../core-concepts/middleware.md) — writing a middleware of your own.
- [Not here yet](./not-here-yet.md) — rate limiting, and what else is planned.
