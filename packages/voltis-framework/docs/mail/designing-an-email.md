# Designing an email

A mail client is not a browser. It supports less CSS than a browser does, and less again in some clients, it runs no scripts, and many clients hold an email's images back until the reader allows them. An email that holds up is designed for that: simple in its structure, readable with its images missing, and tried in the clients its readers use.

This page takes the example app's event reminder a piece at a time, says why each piece is written as it is, and ends with the habits that keep any email readable. [Mail views](./mail-views.md) covers the helpers themselves.

---

## The worked email

The reminder is built from mail views: the layout every email of the app is shown in, a button component, and the reminder's own view, which returns the layout around its content.

```typescript
// shared/Application/Mail/Views/Layouts/MailLayout.ts, its render()
return html`
    <!doctype html>
    <html lang="en">
        <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>${ this.props.title }</title>
            <style>
                body {
                    margin: 0;
                    padding: 24px;
                    font-family: Arial, sans-serif;
                    line-height: 1.5;
                    color: #0f172a;
                    background: #f8fafc;
                }

                a {
                    color: #3b82f6;
                }
            </style>
        </head>
        <body>
            <div style="max-width: 560px; margin: 0 auto; padding: 24px; border-radius: 8px; background: #ffffff;">
                <img src="${ this.embed('public/img/logo.png') }" alt="Example app" width="48" height="48">
                ${ this.props.content }
                <p style="margin: 32px 0 0; font-size: 12px; color: #64748b;">
                    Sent by <a href="${ this.url('/') }">the example app</a>.
                </p>
            </div>
        </body>
    </html>
`;
```

```typescript
// modules/Calendar/Application/Mail/Views/EventReminderMailView.ts, its render()
return new MailLayout({
    title: this.props.title,
    content: html`
        <h1 style="margin: 16px 0; font-size: 22px;">${ this.props.title }</h1>
        <p>Your event starts ${ this.props.startsIn }.</p>
        ${ new MailButton({ label: 'View the event', url: this.props.eventUrl, colour: this.props.accentColour }) }
    `,
});
```

The full classes are on [Mail views](./mail-views.md#layouts-and-components), and in the example app under `shared/Application/Mail/Views/` and `modules/Calendar/Application/Mail/`.

### One column, about 600 pixels wide

The layout puts everything in one centred column, `max-width: 560px; margin: 0 auto`, on a light background. One column of around 600 pixels is the width guides for email most often give: it fits the reading pane of a desktop client, and narrows to fit a phone, since a maximum width gives way to a smaller screen. Two columns side by side are harder to keep readable on a phone's narrow screen.

The `viewport` meta tag asks a phone's mail app to show the email at the phone's own width, rather than shrinking a desktop-sized page to fit.

#### Classic Outlook for Windows

The classic desktop Outlook for Windows draws an email with Microsoft Word's engine, not a browser's, and ignores some CSS a browser follows, the `max-width` of a `<div>` among it: there, the example's column spreads to the full width of the reading pane. The newer Outlook for Windows draws an email as a browser does. When the app's readers use the classic one, build the column from tables, which every client lays out the same way:

```typescript
// shared/Application/Mail/Views/Layouts/TableMailLayout.ts
import { MailView } from 'voltis/mail';
import { html } from 'voltis/view';
import type { Template } from 'voltis/view';

type TableMailLayoutProps = {
    readonly title: string;
    readonly content: Template;
};

export class TableMailLayout extends MailView<TableMailLayoutProps>
{
    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1">
                    <title>${ this.props.title }</title>
                </head>
                <body style="margin: 0; padding: 0; background: #f8fafc;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background: #f8fafc;">
                        <tr>
                            <td align="center" style="padding: 24px;">
                                <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width: 100%; max-width: 560px; background: #ffffff;">
                                    <tr>
                                        <td style="padding: 24px; font-family: Arial, sans-serif; line-height: 1.5; color: #0f172a;">
                                            ${ this.props.content }
                                        </td>
                                    </tr>
                                </table>
                            </td>
                        </tr>
                    </table>
                </body>
            </html>
        `;
    }
}
```

The outer table fills the width and centres the inner one. The inner table's `width="560"` is what classic Outlook follows, and its `max-width` is what lets other clients narrow it on a phone. `role="presentation"` tells a screen reader the tables only lay the email out, so it does not read them out as tables of data.

### Inline styles for what must hold

The layout writes its styles in these places, on purpose:

- **On the element, in `style` attributes,** for what the email's layout depends on: the column's width, its padding, the backgrounds, the button. A style written on the element is the one mail clients follow most reliably.
- **In the `<style>` block,** for what is only a refinement: the body's font and line height, and the colour of links. Some mail clients remove a `<style>` block, or honour only part of it, so nothing the email needs to make sense lives there alone.

Voltis writes the HTML as the mail view gives it, and does not move the `<style>` block's rules onto the elements. A style that must hold is written on the element by hand, as the layout does.

A style whose value changes from mail to mail, such as the button's colour, goes into a `style` attribute through `this.styles()`, which checks it before it is written ([Mail views — styles](./mail-views.md#styles)).

### A button written as a link

`MailButton` is an ordinary link, given padding, a background colour and white text, so it shows as a button:

```typescript
// shared/Application/Mail/Views/Components/MailButton.ts, its render()
return html`
    <p>
        <a
            href="${ this.props.url }"
            style="display: inline-block; padding: 12px 20px; border-radius: 6px; color: #ffffff; text-decoration: none; ${ this.styles({ backgroundColor: this.props.colour }) }"
        >${ this.props.label }</a>
    </p>
`;
```

- **It is text, not an image,** so it shows, and can be clicked, while the email's images are held back.
- **Its label says what happens:** "View the event", not "Click here".
- **It degrades gently.** Classic Outlook for Windows ignores `border-radius`, so there the button has square corners, and it still reads as a button and still works.

### An image with its size and its alternative text

The logo is written with a `width`, a `height` and an `alt`:

```html
<img src="…" alt="Example app" width="48" height="48">
```

- **The size** keeps the space for the image while it is held back or still loading, so the text around it does not jump.
- **The alternative text** is what a client shows in the image's place while images are held back, and what a screen reader reads. An image that only decorates is given `alt=""`, so it is passed over.
- **Words belong in the text, not in an image,** since an image of text is unreadable while images are held back and to a screen reader.

The logo is carried inside the email with `embed()`, so it shows without anything being loaded from the web. [Embedded or linked images](#embedded-or-linked-images) below covers the choice.

### The first line as the preview

Many inboxes show the start of an email's body beside its subject, before it is opened. With no preview text of its own, an email's preview is taken from the first text in its body: in the reminder, the event's title after the logo, then the sentence saying when it starts. Make the first sentence of a mail one that works on its own in that place, and keep text such as "View this email in your browser" out of the top of the body.

---

## Habits that keep an email readable

- **Write a text body too.** Give every mail that matters a `text()` as well as an `html()`. A mail client that shows plain text, or a reader who prefers it, then gets a readable email ([Mail classes — writing both bodies](./mail-classes.md#writing-both-bodies)).
- **Keep links few, and full.** Every link in an email must be a full URL. The link helpers always build one, and an address written in the template's own text is sent as written, so write it in full. A mail with one or two links is easier to act on than one with many.
- **Give the mail one clear action,** such as the reminder's one button, with anything else as plain text below it.
- **Make it readable by everyone:** a `lang` attribute on the `<html>` element, as the layout has, so a screen reader reads the email in the right language; alternative text on every image; text and background colours with enough contrast; headings written as headings.
- **Check it in dark mode.** Some mail clients change an email's colours when the reader's device is in dark mode, and they differ in how far they go. A dark logo on a transparent background can vanish on a dark background, so check a design there, and do not let colour alone carry meaning.

---

## Embedded or linked images

An image in an email is carried inside it with `embed()`, or linked from the app with `url()`:

| | Embedded with `embed()` | Linked with `url()` |
| --- | --- | --- |
| When it shows | With the email, with nothing to load from the web | When the client loads it from the app, which many clients do only once the reader allows images |
| The email's size | Grows by the file's size | Unchanged: the file stays on the app's server |
| Where the file must be | On the host that sends the mail, which for a queued mail is the queue worker's | In the app's `public/` folder, served at `app.url` for as long as the email may be read |
| Caveats | Some clients also list an embedded file as an attachment, and webmail clients differ in how they show one | Nothing shows while images are held back, so the email must read well without it |

A small image that is part of the design, such as a logo, is a good fit for `embed()`. A large one, such as a photograph of each product in an order, is better linked, so the email stays small. Either way, give the image its size and its alternative text, and check how it shows in the clients the app's readers use. [Attachments and images](./attachments-and-images.md) covers where `embed()` reads a file from.

---

## Keep the HTML small

Gmail cuts short an email whose HTML passes about 102 KB, and shows a link to view the rest. A mail view's templates are written with indentation, which the renderer writes as it is, so a long email built from many components can grow faster than it looks. Keep long lists short, link to the full list on the app, and send a separate email rather than one very long one.

---

## What Voltis does not do for you

- **It does not move CSS onto the elements.** The `<style>` block is sent as written: a style that must hold is written on the element.
- **It does not make a text body from the HTML.** A mail with only `html()` is sent with no text body: write `text()`.
- **It does not test how an email looks.** Mail clients differ, and they change: the advice on this page is what is widely true, not a guarantee for every client.

---

## Checking a design

- **Look at it as you build it** with `preview()`, which builds a mail without sending it and hands back its HTML, for a page of the app's own ([Previewing mail](./previewing-mail.md)). The example app's mail demo page shows the reminder this way.
- **Send it to real inboxes before launch.** Send the mail through the app's real mailer to test accounts at the mail providers the app's readers use, and open it on a phone and on a desktop, in light and dark mode, with images allowed and held back.
- **Read the text body too,** in a client set to show plain text.

---

## Related

- [Mail views](./mail-views.md) — the helpers the layout and the button use: links, `styles()` and `embed()`.
- [Mail classes](./mail-classes.md) — where the text body is written, beside the HTML one.
- [Attachments and images](./attachments-and-images.md) — `embed()`, and where it reads a file from.
- [Previewing mail](./previewing-mail.md) — looking at a design without sending it.
- [Layouts and components](../views/layouts-and-components.md) — the same patterns for a page's views.
