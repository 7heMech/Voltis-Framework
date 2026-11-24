# Keeping views simple

A view shapes HTML, and nothing else. It loads nothing, decides no business rule and calls no service: its data arrives ready, in its props, and its `render()` reads like the page it draws. A view kept that way is easy to read, easy to test, and cannot slow a page down with a query hidden in a template.

---

## What belongs where

| Work | Where it goes |
| --- | --- |
| Reading data, checking permissions, deciding what to show | The controller, or the query handler it calls, which hands the view a prepared object |
| Turning a record into what the page shows (a full name, a price with its currency, a date in the visitor's words) | A DTO or a small read model built before the view, or a getter on the view when only this view needs it |
| A piece of markup used in more than one place | A component ([Layouts and components](./layouts-and-components.md)) |
| A long section of one page | A private method of the view that returns a template |
| Formatting several views share | A small class or function, imported |

A little logic in `render()` is fine: a condition, a `map()` over a list. Anything heavier belongs in a getter or a method of the view, or before the view.

---

## When `render()` grows

A view that started small and grew:

```typescript
// ❌ The page's logic is tangled into its markup
export class OrderView extends View<OrderViewProps>
{
    public render(): SiteLayout
    {
        return new SiteLayout({
            title: `Order ${ this.props.order.reference }`,
            content: html`
                <h1>Order ${ this.props.order.reference }</h1>
                <p>${ this.props.order.status === 'shipped' ? 'On its way' : this.props.order.status === 'delivered' ? 'Delivered' : 'Being prepared' }</p>
                <table>
                    ${ this.props.order.lines.map((line) => html`
                        <tr>
                            <td>${ line.name }</td>
                            <td>${ (line.unitPriceInPence * line.quantity / 100).toFixed(2) }</td>
                        </tr>
                    `) }
                </table>
                <p>Total: ${ (this.props.order.lines.reduce((total, line) => total + line.unitPriceInPence * line.quantity, 0) / 100).toFixed(2) }</p>
            `,
        });
    }
}
```

The same page, with each piece given a name:

```typescript
// ✅ render() reads like the page; the work has a place of its own
export class OrderView extends View<OrderViewProps>
{
    public render(): SiteLayout
    {
        return new SiteLayout({
            title: `Order ${ this.props.order.reference }`,
            content: html`
                <h1>Order ${ this.props.order.reference }</h1>
                <p>${ this.statusText }</p>
                ${ this.lineTable() }
                <p>Total: ${ Money.format(this.props.order.totalInPence) }</p>
            `,
        });
    }

    private get statusText(): string
    {
        return OrderView.STATUS_TEXT[this.props.order.status];
    }

    private lineTable(): Template
    {
        return html`
            <table>
                ${ this.props.order.lines.map((line) => new OrderLineView({ line })) }
            </table>
        `;
    }

    private static readonly STATUS_TEXT: Readonly<Record<OrderStatus, string>> = {
        preparing: 'Being prepared',
        shipped: 'On its way',
        delivered: 'Delivered',
    };
}
```

What moved, and where:

- **The status's words** moved to a getter over a lookup, so a new status is one line.
- **The table** moved to a private method, and each row to a component, `OrderLineView`, which another page can place.
- **The total** is computed before the view, in the query handler that built the order's DTO, and the formatting moved to a small `Money` class several views share. A view never adds up an order: that is a rule of the domain, and it belongs where the domain's rules live.

The helpers that read the render (`this.route()`, `this.old()`, `this.pushTo()` and the rest) work from a getter or a method `render()` calls, as they do in `render()` itself. They throw outside a render, such as from the view's constructor.

---

## Testing a view

A view with its data in its props is tested by rendering it with props, through an injected or a constructed `ViewRenderer`, and reading the HTML. Nothing needs mocking, since the view calls nothing. A view that reads the session or builds links is tested through a request instead, since those helpers need one.

---

## Related

- [Views and templates](./views-and-templates.md) — props, values, and placing one view in another.
- [Layouts and components](./layouts-and-components.md) — components, for markup used in more than one place.
- [The application layer](../core-concepts/application-layer.md) — query handlers and DTOs, which hand a view its data ready to show.
- [Building with Vue](../frontend/building-with-vue.md) — the same advice for a Vue page: keep the component thin, and the logic in a file of its own.
