/* eslint-disable @typescript-eslint/no-explicit-any */
export const runtime = "nodejs";

const FALLBACK_ALLOWED_ORIGINS = new Set([
  "https://islandmurphybeds.com",
  "https://www.islandmurphybeds.com",
  "https://island-murphy-bed.myshopify.com",
  "https://islandmurphybeds.myshopify.com",
  "https://murphybedplace.com",
  "https://www.murphybedplace.com",
  "https://hi70xm-dw.myshopify.com",
]);

let cachedAccessToken: string | null = null;
let cachedAccessTokenExpiresAt = 0;

type RequestBody = {
  variantId?: string | number;
  variantID?: string | number;
  quantity?: string | number;
  customizationPriceCents?: string | number;
  basePriceCents?: string | number;
  horizontalSizeUpchargeCents?: string | number;
  fullOrderTotalCents?: string | number;
  depositPercentage?: string | number;
  depositAmountCents?: string | number;
  remainingBalanceCents?: string | number;
  paymentStage?: string;
  finalTotalCents?: string | number;
  properties?: Record<string, unknown>;
  currencyCode?: string;
};

function getAllowedOrigins() {
  const csv = process.env.ALLOWED_ORIGINS_CSV?.trim();

  if (!csv) return FALLBACK_ALLOWED_ORIGINS;

  const values = csv
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  return new Set(values.length ? values : Array.from(FALLBACK_ALLOWED_ORIGINS));
}

function corsHeaders(origin: string | null) {
  const headers = new Headers();
  const allowedOrigins = getAllowedOrigins();

  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }

  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type");
  headers.set("Access-Control-Max-Age", "86400");
  headers.set("Vary", "Origin");

  return headers;
}

function jsonWithCors(req: Request, payload: unknown, status = 200) {
  const headers = corsHeaders(req.headers.get("origin"));
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(payload), { status, headers });
}

function sanitizeStoreDomain(domain?: string) {
  if (!domain) return "";
  return domain
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

function toPositiveInt(value: unknown, fallback = 1) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return fallback;
  const integerValue = Math.floor(numberValue);
  return integerValue > 0 ? integerValue : fallback;
}

function toOptionalPositiveInt(value: unknown) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return 0;
  const integerValue = Math.floor(numberValue);
  return integerValue > 0 ? integerValue : 0;
}

function toNonNegativeInt(value: unknown, fallback = 0) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return fallback;
  const integerValue = Math.floor(numberValue);
  return integerValue >= 0 ? integerValue : fallback;
}

function stringifyPropertyValue(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatVariantGid(id: string | number) {
  const stringValue = String(id).trim();
  if (!stringValue) return "";
  return stringValue.startsWith("gid://shopify/ProductVariant/")
    ? stringValue
    : `gid://shopify/ProductVariant/${stringValue}`;
}

function getCustomAttributes(properties: Record<string, unknown> = {}) {
  return Object.entries(properties).map(([key, value]) => ({
    key: String(key),
    value: stringifyPropertyValue(value),
  }));
}

function moneyFromCents(cents: number, currencyCode: string) {
  return {
    amount: (cents / 100).toFixed(2),
    currencyCode,
  };
}

function hasClientCredentialsConfigured() {
  return Boolean(process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET);
}

function clearCachedAccessToken() {
  cachedAccessToken = null;
  cachedAccessTokenExpiresAt = 0;
}

async function fetchClientCredentialsToken(storeDomain: string) {
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error("Missing SHOPIFY_CLIENT_ID or SHOPIFY_CLIENT_SECRET");
  }

  const tokenUrl = `https://${storeDomain}/admin/oauth/access_token`;
  const body = new URLSearchParams();
  body.set("grant_type", "client_credentials");
  body.set("client_id", clientId);
  body.set("client_secret", clientSecret);

  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });

  const raw = await response.text();

  let data: any = null;
  try {
    data = JSON.parse(raw);
  } catch {
    data = { raw };
  }

  if (!response.ok || !data?.access_token) {
    console.error("Token exchange failed:", {
      status: response.status,
      body: data,
    });
    throw new Error(
      data?.error_description ||
        data?.error ||
        `Token exchange failed with status ${response.status}`
    );
  }

  const expiresIn = Number(data.expires_in || 86399);
  cachedAccessToken = String(data.access_token);
  cachedAccessTokenExpiresAt = Date.now() + expiresIn * 1000;

  return cachedAccessToken;
}

async function getShopifyAccessToken(storeDomain: string) {
  if (hasClientCredentialsConfigured()) {
    const now = Date.now();

    if (
      cachedAccessToken &&
      cachedAccessTokenExpiresAt &&
      now < cachedAccessTokenExpiresAt - 60_000
    ) {
      return {
        token: cachedAccessToken,
        authMode: "client_credentials_cached",
      };
    }

    const token = await fetchClientCredentialsToken(storeDomain);

    return {
      token,
      authMode: "client_credentials_fresh",
    };
  }

  const staticToken = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;

  if (staticToken) {
    return {
      token: staticToken,
      authMode: "static_admin_token",
    };
  }

  throw new Error(
    "Missing Shopify credentials. Provide SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET, or SHOPIFY_ADMIN_ACCESS_TOKEN."
  );
}

async function shopifyGraphQLRequest(params: {
  storeDomain: string;
  apiVersion: string;
  query: string;
  variables?: Record<string, unknown>;
}) {
  const { storeDomain, apiVersion, query, variables } = params;

  let { token, authMode } = await getShopifyAccessToken(storeDomain);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const endpoint = `https://${storeDomain}/admin/api/${apiVersion}/graphql.json`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": token,
      },
      body: JSON.stringify({ query, variables }),
    });

    const raw = await response.text();

    let json: any = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = { raw };
    }

    if (response.status === 401 && hasClientCredentialsConfigured() && attempt === 0) {
      console.warn(
        "Received 401 from Shopify GraphQL. Clearing cached token and retrying once."
      );
      clearCachedAccessToken();
      const refreshed = await getShopifyAccessToken(storeDomain);
      token = refreshed.token;
      authMode = refreshed.authMode;
      continue;
    }

    return {
      status: response.status,
      json,
      authMode,
    };
  }

  throw new Error("Shopify auth retry failed");
}

export async function OPTIONS(req: Request) {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(req.headers.get("origin")),
  });
}

export async function POST(req: Request) {
  try {
    const origin = req.headers.get("origin");
    const allowedOrigins = getAllowedOrigins();

    if (origin && !allowedOrigins.has(origin)) {
      return jsonWithCors(req, { ok: false, errors: ["Origin not allowed"] }, 403);
    }

    let body: RequestBody;
    try {
      body = await req.json();
    } catch {
      return jsonWithCors(req, { ok: false, errors: ["Invalid JSON body"] }, 400);
    }

    const variantIdRaw = body?.variantId ?? body?.variantID;
    const quantity = toPositiveInt(body?.quantity, 1);
    const customizationPriceCents = toNonNegativeInt(body?.customizationPriceCents, 0);
    const fullOrderTotalCents = toOptionalPositiveInt(body?.fullOrderTotalCents);
    const depositAmountCents = toOptionalPositiveInt(body?.depositAmountCents);
    const remainingBalanceCents = toNonNegativeInt(body?.remainingBalanceCents, 0);
    const requestedCheckoutTotalCents = toOptionalPositiveInt(body?.finalTotalCents);
    const depositPercentage = toOptionalPositiveInt(body?.depositPercentage);
    const paymentStage = String(body?.paymentStage || "deposit").trim().toLowerCase();
    const properties =
      body?.properties && typeof body.properties === "object" && !Array.isArray(body.properties)
        ? body.properties
        : {};

    const currencyCode = String(process.env.DEFAULT_CURRENCY_CODE || "CAD")
      .trim()
      .toUpperCase();

    if (!variantIdRaw) {
      return jsonWithCors(req, { ok: false, errors: ["variantId is required"] }, 400);
    }

    const variantId = formatVariantGid(variantIdRaw);

    if (!variantId) {
      return jsonWithCors(req, { ok: false, errors: ["Invalid variantId"] }, 400);
    }

    if (paymentStage !== "deposit") {
      return jsonWithCors(
        req,
        { ok: false, errors: ["This endpoint only creates the initial deposit checkout"] },
        400
      );
    }

    if (quantity !== 1) {
      return jsonWithCors(
        req,
        { ok: false, errors: ["This Murphy Bed checkout only accepts quantity 1"] },
        400
      );
    }

    if (
      fullOrderTotalCents <= 0 ||
      depositAmountCents <= 0 ||
      remainingBalanceCents <= 0 ||
      depositPercentage !== 50
    ) {
      return jsonWithCors(
        req,
        {
          ok: false,
          errors: [
            "fullOrderTotalCents, depositAmountCents, remainingBalanceCents, and a 50% depositPercentage are required",
          ],
        },
        400
      );
    }

    if (requestedCheckoutTotalCents <= 0) {
      return jsonWithCors(
        req,
        { ok: false, errors: ["finalTotalCents must contain the deposit amount"] },
        400
      );
    }

    if (requestedCheckoutTotalCents !== depositAmountCents) {
      return jsonWithCors(
        req,
        { ok: false, errors: ["finalTotalCents must match depositAmountCents"] },
        400
      );
    }

    if (depositPercentage !== 50) {
      return jsonWithCors(
        req,
        { ok: false, errors: ["Only the configured 50% deposit is accepted"] },
        400
      );
    }

    {
      const expectedDepositCents = Math.round(fullOrderTotalCents * 0.5);
      const expectedRemainingCents = fullOrderTotalCents - expectedDepositCents;

      if (requestedCheckoutTotalCents !== expectedDepositCents) {
        return jsonWithCors(
          req,
          {
            ok: false,
            errors: ["Deposit amount does not equal 50% of the full order total"],
          },
          400
        );
      }

      if (remainingBalanceCents !== expectedRemainingCents) {
        return jsonWithCors(
          req,
          {
            ok: false,
            errors: ["Remaining balance does not match the full order total"],
          },
          400
        );
      }
    }

    const storeDomain = sanitizeStoreDomain(process.env.SHOPIFY_STORE_DOMAIN);
    const apiVersion = (process.env.SHOPIFY_API_VERSION || "2026-01").trim();

    if (!storeDomain) {
      return jsonWithCors(req, { ok: false, errors: ["Missing SHOPIFY_STORE_DOMAIN"] }, 500);
    }

    /*
     * The complete 50% deposit is applied as a price override on the actual
     * Shopify variant. This keeps the product/variant attached to the order,
     * while the checkout subtotal becomes the deposit amount instead of the
     * catalog price. Do not add a second customization line item here, because
     * the deposit already includes the base product and every selected option.
     */
    const lineItems = [
      {
        variantId,
        quantity,
        priceOverride: moneyFromCents(requestedCheckoutTotalCents, currencyCode),
        customAttributes: getCustomAttributes(properties),
      },
    ];

    const noteParts = ["Initial 50% Murphy Bed deposit checkout."];
    if (fullOrderTotalCents > 0) {
      noteParts.push(
        `Full configured total: ${(fullOrderTotalCents / 100).toFixed(2)} ${currencyCode}.`
      );
    }
    noteParts.push(
      `Deposit due now: ${(requestedCheckoutTotalCents / 100).toFixed(2)} ${currencyCode}.`
    );
    if (remainingBalanceCents > 0) {
      noteParts.push(
        `Remaining after installation: ${(remainingBalanceCents / 100).toFixed(2)} ${currencyCode}.`
      );
    }

    const mutation = `
      mutation DraftOrderCreate($input: DraftOrderInput!) {
        draftOrderCreate(input: $input) {
          draftOrder {
            id
            invoiceUrl
            subtotalPriceSet {
              presentmentMoney {
                amount
                currencyCode
              }
            }
            totalPriceSet {
              presentmentMoney {
                amount
                currencyCode
              }
            }
          }
          userErrors {
            field
            message
          }
        }
      }
    `;

    console.log("50% deposit draft order request started", {
      storeDomain,
      apiVersion,
      hasClientCredentials: hasClientCredentialsConfigured(),
      hasStaticToken: Boolean(process.env.SHOPIFY_ADMIN_ACCESS_TOKEN),
      quantity,
      customizationPriceCents,
      fullOrderTotalCents,
      depositAmountCents: requestedCheckoutTotalCents,
      remainingBalanceCents,
      currencyCode,
      allowedOrigins: Array.from(allowedOrigins),
    });

    const response = await shopifyGraphQLRequest({
      storeDomain,
      apiVersion,
      query: mutation,
      variables: {
        input: {
          lineItems,
          presentmentCurrencyCode: currencyCode,
          note: noteParts.join(" "),
          tags: [
            "murphy-bed",
            "50-percent-deposit",
            "deposit-checkout",
            "balance-outstanding",
          ],
        },
      },
    });

    const { status, json, authMode } = response;

    if (status >= 400) {
      console.error("Shopify GraphQL HTTP error", { status, json });

      const topErrors = Array.isArray(json?.errors)
        ? json.errors.map((error: any) => error?.message || "Unknown GraphQL error")
        : [`Shopify request failed with status ${status}`];

      return jsonWithCors(
        req,
        { ok: false, errors: topErrors, auth_mode: authMode },
        500
      );
    }

    if (Array.isArray(json?.errors) && json.errors.length > 0) {
      console.error("Shopify GraphQL top-level errors", json.errors);

      return jsonWithCors(
        req,
        {
          ok: false,
          errors: json.errors.map(
            (error: any) => error?.message || "Unknown GraphQL error"
          ),
          auth_mode: authMode,
        },
        500
      );
    }

    const result = json?.data?.draftOrderCreate;
    const userErrors = Array.isArray(result?.userErrors) ? result.userErrors : [];

    if (userErrors.length > 0) {
      return jsonWithCors(
        req,
        {
          ok: false,
          errors: userErrors.map(
            (error: any) => error?.message || "Unknown user error"
          ),
          fields: userErrors.map((error: any) => error?.field || []),
          auth_mode: authMode,
        },
        400
      );
    }

    const draftOrder = result?.draftOrder;
    const invoiceUrl = draftOrder?.invoiceUrl;

    if (!invoiceUrl) {
      console.error("Draft order created but invoiceUrl missing", json);

      return jsonWithCors(
        req,
        {
          ok: false,
          errors: ["Draft order created but invoice URL was not returned"],
          auth_mode: authMode,
        },
        500
      );
    }

    return jsonWithCors(
      req,
      {
        ok: true,
        invoice_url: invoiceUrl,
        draft_order_id: draftOrder?.id || null,
        checkout_subtotal:
          draftOrder?.subtotalPriceSet?.presentmentMoney?.amount || null,
        checkout_total: draftOrder?.totalPriceSet?.presentmentMoney?.amount || null,
        currency_code:
          draftOrder?.totalPriceSet?.presentmentMoney?.currencyCode || currencyCode,
        full_order_total_cents: fullOrderTotalCents || null,
        deposit_amount_cents: requestedCheckoutTotalCents,
        remaining_balance_cents: remainingBalanceCents || null,
        auth_mode: authMode,
      },
      200
    );
  } catch (error: any) {
    console.error("Runtime Error:", error?.message || error);

    return jsonWithCors(
      req,
      {
        ok: false,
        errors: [error?.message || "Internal Server Error"],
      },
      500
    );
  }
}
