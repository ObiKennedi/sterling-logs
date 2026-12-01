/**
 * Sociopay Payment Gateway Service
 * Official Documentation: https://dsociopa.readme.io
 * Official API Base: https://dsociopay.com
 */

import crypto from "crypto";

export interface SociopayConfig {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
}

export function getSociopayConfig(): SociopayConfig {
  return {
    publicKey: process.env.SOCIOPAY_PUBLIC_KEY || "piapp5pa4pappppa3i535534i",
    secretKey: process.env.SOCIOPAY_SECRET_KEY || "74p4i9ap47p4p494pi9p4pi44",
    baseUrl: process.env.SOCIOPAY_BASE_URL || "https://dsociopay.com",
  };
}

export interface InitiateSociopayParams {
  amount: number;
  email: string;
  reference: string;
  orderId?: string;
  productTitle?: string;
  callbackUrl?: string;
  phoneNumber?: string;
  metadata?: Record<string, unknown>;
}

export interface SociopayInitiationResponse {
  success: boolean;
  reference: string;
  transactionId?: string;
  paymentReference?: string;
  checkoutUrl?: string;
  accountDetails?: {
    bankName: string;
    accountNumber: string;
    accountName: string;
    expiresInMinutes: number;
  };
  instructions: string;
  raw?: unknown;
}

export interface SociopayVerificationResponse {
  success: boolean;
  verified: boolean;
  reference: string;
  amount?: number;
  currency?: string;
  status?: string;
  customerEmail?: string;
  raw?: unknown;
}

/**
 * Ensures the redirect-link sent to Sociopay is a public HTTPS URL.
 * Sociopay embeds redirect-link as Paga's `charge_url` query param, and
 * checkout.paga.com rejects `http://` or `localhost` URLs with 403 Forbidden (nginx).
 */
function resolveSafeRedirectLink(callbackUrl?: string): string {
  const candidates = [
    callbackUrl,
    process.env.NEXT_PUBLIC_APP_URL
      ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/+$/, "")}/dashboard`
      : undefined,
    process.env.BETTER_AUTH_URL
      ? `${process.env.BETTER_AUTH_URL.replace(/\/+$/, "")}/dashboard`
      : undefined,
    process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL.replace(/^https?:\/\//, "").replace(/\/+$/, "")}/dashboard`
      : undefined,
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      const isLocal =
        parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "::1" ||
        parsed.hostname.endsWith(".local");
      if (parsed.protocol === "https:" && !isLocal) {
        return parsed.toString();
      }
    } catch {
      // Ignore malformed URL candidates
    }
  }

  // Fallback to canonical live production domain (avoids 308 redirect & Paga 403)
  return "https://www.sterlinglogs.com/dashboard";
}

/**
 * Initiates a real-time Sociopay checkout session via the official /api/create/link/ endpoint.
 * Returns a live Paga multi-rail payment link supporting Card, Bank Transfer, USSD, and Agent payment.
 */
export async function initiateSociopayPayment(
  params: InitiateSociopayParams
): Promise<SociopayInitiationResponse> {
  const { amount, email, reference, callbackUrl } = params;
  const config = getSociopayConfig();

  const redirectLink = resolveSafeRedirectLink(callbackUrl);

  const endpoint = `${config.baseUrl.replace(/\/+$/, "")}/api/create/link/`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "private-Key": config.secretKey.trim(),
        "Accept": "application/json",
      },
      body: JSON.stringify({
        email: email.trim().toLowerCase(),
        amount: Math.round(amount),
        "redirect-link": redirectLink,
      }),
      signal: AbortSignal.timeout(10000),
    });

    const data = await res.json().catch(() => null);

    if (res.ok && data?.status === "success" && data?.payment_link) {
      let paymentReference: string | undefined;
      try {
        const parsedLink = new URL(data.payment_link);
        paymentReference = parsedLink.searchParams.get("payment_reference") || undefined;
      } catch {
        // Ignore if link cannot be parsed
      }

      return {
        success: true,
        reference,
        transactionId: data.id || reference,
        paymentReference,
        checkoutUrl: data.payment_link,
        instructions: `Proceed to the Sociopay checkout window to complete your payment of ₦${amount.toLocaleString()}. Payment options: Card, USSD, and Bank Transfer.`,
        raw: data,
      };
    }

    console.warn(`[Sociopay Service] ${endpoint} returned error:`, res.status, data);

    // If link creation fails or invalid key returned, try virtual account fallback
    const accountRes = await createSociopayVirtualAccount({
      email,
      username: email.split("@")[0],
    });

    if (accountRes && accountRes.accountNumber) {
      return {
        success: true,
        reference,
        accountDetails: accountRes,
        instructions: `Transfer exactly ₦${amount.toLocaleString()} to ${accountRes.bankName} (${accountRes.accountNumber} - ${accountRes.accountName}). Your payment will be auto-credited upon receipt.`,
      };
    }
  } catch (err) {
    console.error(`[Sociopay Service] Network error connecting to ${endpoint}:`, err);
  }

  // Safe internal fallback if gateway is temporarily unreachable
  return {
    success: false,
    reference,
    instructions: `Sociopay gateway service is momentarily processing. Please try again or use PalmPay direct transfer.`,
  };
}

/**
 * Creates a dedicated Sociopay Virtual Account via /api/create/account/
 */
export async function createSociopayVirtualAccount(params: {
  email: string;
  username?: string;
  phoneNumber?: string;
  bank?: "palmpay" | "paga";
}): Promise<{
  bankName: string;
  accountNumber: string;
  accountName: string;
  expiresInMinutes: number;
} | null> {
  const config = getSociopayConfig();
  const endpoint = `${config.baseUrl.replace(/\/+$/, "")}/api/create/account/`;

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "private-Key": config.secretKey.trim(),
        "Accept": "application/json",
      },
      body: JSON.stringify({
        email: params.email.trim().toLowerCase(),
        username: params.username || params.email.split("@")[0],
        phone_number: params.phoneNumber || "08164065542",
        bank: params.bank || "paga",
      }),
      signal: AbortSignal.timeout(10000),
    });

    const data = await res.json().catch(() => null);

    if (res.ok && data?.status === "success" && data?.account_number) {
      return {
        bankName: data.bank_name || "Paga",
        accountNumber: data.account_number,
        accountName: data.account_name || "SterlingLogs Customer",
        expiresInMinutes: 60,
      };
    }

    console.warn(`[Sociopay Account API] Failed:`, res.status, data);
    return null;
  } catch (err) {
    console.error(`[Sociopay Account API] Network exception:`, err);
    return null;
  }
}

/**
 * Sociopay does not expose a REST transaction status polling endpoint;
 * payment confirmation is delivered asynchronously via POST /api/webhooks/sociopay.
 * Database verification is handled in /api/checkout/verify.
 */
export async function verifySociopayPayment(
  reference: string
): Promise<SociopayVerificationResponse> {
  return {
    success: true,
    verified: false,
    reference,
    status: "awaiting_webhook",
  };
}

/**
 * Verifies incoming dSociopay-Signature header using HMAC-SHA256 over the raw request body.
 * Supports SOCIOPAY_WEBHOOK_SECRET (if configured) or SOCIOPAY_SECRET_KEY.
 */
export function verifySociopayWebhookSignature(
  rawBody: string,
  signature: string
): boolean {
  if (!signature) return false;
  const config = getSociopayConfig();
  const secrets = Array.from(
    new Set(
      [process.env.SOCIOPAY_WEBHOOK_SECRET, config.secretKey, config.publicKey]
        .filter((s): s is string => Boolean(s && s.trim()))
        .map((s) => s.trim())
    )
  );

  const sigBuf = Buffer.from(signature.trim().toLowerCase(), "utf8");
  const bodyVariants = rawBody.endsWith("\n")
    ? [rawBody, rawBody.trimEnd()]
    : [rawBody];

  for (const secret of secrets) {
    for (const payload of bodyVariants) {
      try {
        const expected = crypto
          .createHmac("sha256", secret)
          .update(payload, "utf8")
          .digest("hex")
          .toLowerCase();
        const expectedBuf = Buffer.from(expected, "utf8");
        if (
          expectedBuf.length === sigBuf.length &&
          crypto.timingSafeEqual(expectedBuf, sigBuf)
        ) {
          return true;
        }
      } catch {
        // Try next variant/secret
      }
    }
  }

  return false;
}
