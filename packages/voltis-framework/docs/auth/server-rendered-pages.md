# Server-rendered sign-in pages

The starter kit's sign-in pages are Vue pages. An app that renders its pages on the server writes them as [views](../views/index.md) instead, with plain HTML forms, and the framework's calls behind them are the same. This page shows a sign-in page and a password reset page; sign-up and the rest follow the same shape.

---

## Signing in

The page and its form, in the web group, so the form helpers can read the session:

```typescript
// modules/Accounts/Interface/Views/SignInView.ts
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type SignInViewProps = {
    readonly next: string;
};

export class SignInView extends View<SignInViewProps>
{
    public render(): Template
    {
        return html`
            <main class="page">
                <h1>Sign in</h1>
                <form method="post" action="${ this.route('accounts.sign-in') }">
                    ${ this.csrfInputField() }
                    <input type="hidden" name="next" value="${ this.props.next }">
                    <label class="field">
                        <span>Email</span>
                        <input name="email" type="email" value="${ this.old('email') }" autocomplete="email">
                        ${ this.errors('email').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <label class="field">
                        <span>Password</span>
                        <input name="password" type="password" autocomplete="current-password">
                    </label>
                    <button type="submit">Sign in</button>
                </form>
            </main>
        `;
    }
}
```

```typescript
// modules/Accounts/Interface/Controllers/SignInPageController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { SignInRequest } from '@modules/Users/Interface/Requests/SignInRequest';
import { SignInView } from '@modules/Accounts/Interface/Views/SignInView';

export class SignInPageControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.view(SignInView, { next: await context.auth.intendedPath('/') });
    }

    public async signIn(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(SignInRequest);

        await context.auth.authenticate(input);

        return context.redirect.to(await context.auth.intendedPath('/'));
    }
}

export const SignInPageController = bindController(SignInPageControllerDefinition);
```

```typescript
// modules/Accounts/Interface/Routes/accounts.routes.ts
import { RequireGuestMiddleware } from 'voltis/auth';
import { HttpGroup } from 'voltis/http';
import type { Router } from 'voltis/http';

import { SignInPageController } from '@modules/Accounts/Interface/Controllers/SignInPageController';

export function registerAccountsRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web, RequireGuestMiddleware] }, (group) =>
    {
        group.get('/sign-in', SignInPageController.show).name('accounts.sign-in.show');
        group.post('/sign-in', SignInPageController.signIn).name('accounts.sign-in');
    });
}
```

- **A failed sign-in redirects back to the form,** with the error under `email` and the address put back, by the default exception handler: `InvalidCredentialsException` is a validation failure, and a form a browser sent is answered with a redirect rather than a `422`. The password is never put back.
- **`next` rides in a hidden field.** A browser sent to the sign-in page by the auth group arrives with `?next=` in its address. `intendedPath()` reads it there when the page is shown, and from the form's field when it is posted, and answers it only when it is a path inside the app, so the hidden field cannot send anyone to another site ([Signing in and out — Back to the page asked for](./signing-in-and-out.md#back-to-the-page-asked-for)).
- **`auth.pages.signIn`** in `config/auth.ts` names this page's address, `/sign-in`, so the framework sends browsers here.
- **The form posts with the CSRF token,** from `csrfInputField()`, since the route is in the web group ([CSRF protection](../session/csrf.md)).

Sign-up follows the same shape: a form, a request class, and a controller that calls `Auth.createUser()`, then `context.auth.establishSession()` ([Signing in and out — Signing in a user your code already holds](./signing-in-and-out.md#signing-in-a-user-your-code-already-holds)).

---

## Resetting a password

The page a reset link opens reads the token from its address, and carries it in a hidden field, so the token is posted when the person presses the button, never used by opening the link:

```typescript
// modules/Accounts/Interface/Views/ResetPasswordView.ts
import { View, html } from 'voltis/view';
import type { Template } from 'voltis/view';

type ResetPasswordViewProps = {
    readonly token: string;
};

export class ResetPasswordView extends View<ResetPasswordViewProps>
{
    public render(): Template
    {
        return html`
            <main class="page">
                <h1>Choose a new password</h1>
                <form method="post" action="${ this.route('accounts.reset-password') }">
                    ${ this.csrfInputField() }
                    <input type="hidden" name="token" value="${ this.props.token }">
                    ${ this.errors('token').map((message) => html`<p class="field-error">${ message }</p>`) }
                    <label class="field">
                        <span>New password</span>
                        <input name="password" type="password" autocomplete="new-password">
                        ${ this.errors('password').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <label class="field">
                        <span>Type it again</span>
                        <input name="passwordConfirmation" type="password" autocomplete="new-password">
                        ${ this.errors('passwordConfirmation').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <button type="submit">Set my password</button>
                </form>
            </main>
        `;
    }
}
```

```typescript
// modules/Accounts/Interface/Controllers/ResetPasswordPageController.ts
import { Passwords } from 'voltis/auth';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { v } from 'voltis/validation';

import { ResetPasswordRequest } from '@modules/Users/Interface/Requests/ResetPasswordRequest';
import { ResetPasswordView } from '@modules/Accounts/Interface/Views/ResetPasswordView';

export class ResetPasswordPageControllerDefinition extends Controller
{
    public async show(context: Context): Promise<HttpResponse>
    {
        const token = await context.request.query.as('token', v.string().max(256));

        return context.response.view(ResetPasswordView, { token: token ?? '' });
    }

    public async reset(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ResetPasswordRequest);

        await Passwords.reset({ token: input.token, password: input.password });

        return context.redirect.to('/sign-in');
    }
}

export const ResetPasswordPageController = bindController(ResetPasswordPageControllerDefinition);
```

A token that sets no password redirects back to the form with *This link is no longer valid. Ask for a new one.* under `token`. A failed check of the new password redirects back with the token still in the hidden field, since the view is rendered from the page's own address again. The reset signs the user out everywhere and does not sign them in, so the page sends them to sign in. `auth.pages.resetPassword` names this page's address, and the first-password page is the same with `auth.pages.setPassword`.

---

## Related

- [Forms](../views/forms.md) — `csrfInputField()`, `old()` and `errors()`, and the redirect back.
- [Views](../views/index.md) — writing a page as a view.
- [Signing in and out](./signing-in-and-out.md) — `authenticate()` and `intendedPath()`.
- [Passwords](./passwords.md) — reset links and what a reset does.
- [The starter kit](./starter-kit.md) — the same pages as Vue pages.
