# Island Murphy Beds — 50% Deposit Checkout

This Next.js/Vercel API creates a Shopify Draft Order checkout for the **initial 50% deposit**.

## What changed

- Uses Shopify `DraftOrderLineItemInput.priceOverride` on the selected product variant.
- Checkout subtotal is the deposit amount received as `finalTotalCents`.
- The full product configuration remains attached as custom attributes.
- Does not add a separate `Customizations` line item, preventing double charging.
- Adds draft-order tags and a note showing the full total, deposit, and remaining balance.
- Validates that the deposit is exactly 50% of `fullOrderTotalCents`.

## Required Vercel environment variables

- `SHOPIFY_STORE_DOMAIN`
- Either:
  - `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET`, or
  - `SHOPIFY_ADMIN_ACCESS_TOKEN`
- Optional: `SHOPIFY_API_VERSION` (defaults to `2026-01`)
- Optional: `DEFAULT_CURRENCY_CODE` (defaults to `CAD`)
- Optional: `ALLOWED_ORIGINS_CSV`

The Shopify app/token needs the `write_draft_orders` scope.

## Expected storefront payload

```json
{
  "variantId": "123456789",
  "quantity": 1,
  "fullOrderTotalCents": 299500,
  "depositPercentage": 50,
  "depositAmountCents": 149750,
  "remainingBalanceCents": 149750,
  "paymentStage": "deposit",
  "finalTotalCents": 149750,
  "currencyCode": "CAD",
  "properties": {
    "Payment Plan": "50% deposit today / 50% after installation"
  }
}
```

## Remaining balance

This project creates only the initial deposit checkout. After installation, create a second Shopify Draft Order for the remaining balance and send its invoice to the customer. That can be done manually in Shopify Admin or through a separate protected admin endpoint.

## Review notes

- The route uses the same rounding rule as the storefront (`Math.round(total * 0.5)`).
- The API requires the complete 50/50 payload and quantity `1`.
- Currency is controlled by `DEFAULT_CURRENCY_CODE` on Vercel rather than by the browser.
- This is suitable for duplicate-theme functional testing. Before public launch, pricing should be recalculated server-side from trusted option rules because browser-supplied customization totals can be modified by a determined user.
