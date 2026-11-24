// Composed over `live-app` as `modules/SessionViews/Interface/Views/EventFormView.ts`.
import { View, html } from "@voltis/modules/View/main";
import type { Template } from "@voltis/modules/View/main";

// A form that fills itself in again after a failed submission: the
// session's CSRF token in the head and in the form, each field's old
// value and its messages.
export class EventFormView extends View
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>New event</title>
                    ${ this.csrfMetaTag() }
                </head>
                <body>
                    <form method="post" action="/v/form">
                        ${ this.csrfInputField() }
                        <input id="title" name="title" value="${ this.old("title") }">
                        <p id="title-errors">${ this.errors("title").join(" | ") }</p>
                        <input id="password" type="password" name="password" value="${ this.old("password") }">
                        <p id="password-errors">${ this.errors("password").join(" | ") }</p>
                    </form>
                </body>
            </html>
        `;
    }
}
