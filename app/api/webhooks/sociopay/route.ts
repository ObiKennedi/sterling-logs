import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifySociopayWebhookSignature } from "@/lib/services/sociopay";
import { getTelegramConfig, sendTelegramMessage } from "@/lib/services/telegram";
import { formatNaira } from "@/lib/utils/format";

export const dynamic = "force-dynamic";

function parseNumericAmount(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const cleaned = value.replace(/[^0-9.-]/g, "");
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/**
 * GET /api/webhooks/sociopay
 * Health check & webhook registration verification
 */
export async function GET() {
  return NextResponse.json({
    status: "active",
    gateway: "sociopay",
    timestamp: new Date().toISOString(),
  });
}

/**
 * POST /api/webhooks/sociopay
 * Receives automated real-time transaction notifications from dSociopay.
 *
 * Official payload format (https://dsociopa.readme.io/reference/webhook-documentation):
 * Header: dSociopay-Signature (HMAC-SHA256 hex digest of raw request body)
 * Body:
 * {
 *   "event": "payment_received",
 *   "data": {
 *     "transaction_id": "PLwUu2dPJ2kSJSHcUNn3cT",
 *     "amount": "10.0",
 *     "fee": "0.0992",
 *     "settlement": "9.9008",
 *     "currency": "NGN",
 *     "customer": {
 *       "name": "dSocio (dSociosms)",
 *       "email": "dsociocompany@gmail.com",
 *       "account_number": "0776620402"
 *     }
 *   }
 * }
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Verify HMAC-SHA256 signature against the exact raw request body
    const signature =
      request.headers.get("dsociopay-signature") ||
      request.headers.get("dSociopay-Signature");

    const rawBody = await request.text();
    if (!rawBody) {
      return NextResponse.json({ error: "Empty payload" }, { status: 400 });
    }

    if (!signature) {
      const headerNames = Array.from(request.headers.keys()).join(", ");
      console.warn(
        "[Sociopay Webhook] Missing dSociopay-Signature header. Received headers:",
        headerNames
      );
      await notifyAdmin(
        `⚠️ <b>Sociopay Webhook Received Without Signature</b>\n` +
          `• <b>Headers:</b> <code>${headerNames.slice(0, 200)}</code>\n` +
          `• <b>Payload:</b> <code>${rawBody.slice(0, 250)}</code>`
      );
      return NextResponse.json({ error: "Missing signature" }, { status: 400 });
    }

    if (!verifySociopayWebhookSignature(rawBody, signature)) {
      console.warn(
        "[Sociopay Webhook] Invalid dSociopay-Signature header.",
        "sigPrefix=",
        signature.slice(0, 12),
        "hasWebhookSecretEnv=",
        Boolean(process.env.SOCIOPAY_WEBHOOK_SECRET),
        "bodyPreview=",
        rawBody.slice(0, 300)
      );
      await notifyAdmin(
        `⚠️ <b>Sociopay Webhook Signature Mismatch (403)</b>\n` +
          `dSociopay sent a payment webhook, but <code>dSociopay-Signature</code> did not match your configured key.\n` +
          `• Set your dSociopay dashboard's <b>Webhook Security Key</b> as <code>SOCIOPAY_WEBHOOK_SECRET</code> in Vercel.\n` +
          `• <b>Payload Preview:</b> <code>${rawBody.slice(0, 250)}</code>`
      );
      return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON format" }, { status: 400 });
    }

    console.log("[Sociopay Webhook] Verified payload:", rawBody);

    const event = String(body.event || body.type || body.action || "").toLowerCase();
    const data = (
      body.data && typeof body.data === "object"
        ? body.data
        : body.payload && typeof body.payload === "object"
          ? body.payload
          : body
    ) as Record<string, unknown>;
    const customer = (
      data.customer && typeof data.customer === "object" ? data.customer : {}
    ) as Record<string, unknown>;
    const payer = (
      data.payer && typeof data.payer === "object"
        ? data.payer
        : data.user && typeof data.user === "object"
          ? data.user
          : {}
    ) as Record<string, unknown>;

    const transactionId = String(
      data.transaction_id ||
        data.id ||
        data.payment_reference ||
        data.reference ||
        data.tx_ref ||
        data.txRef ||
        data.transaction_reference ||
        body.transaction_id ||
        body.id ||
        body.payment_reference ||
        body.reference ||
        ""
    ).trim();

    const secondaryRef = String(
      data.payment_reference || data.reference || data.id || body.payment_reference || ""
    ).trim();

    const bodyCustomer = (
      body.customer && typeof body.customer === "object" ? body.customer : {}
    ) as Record<string, unknown>;

    const amount = parseNumericAmount(
      data.amount ??
        data.amount_paid ??
        body.amount ??
        body.amount_paid ??
        data.settlement ??
        data.settlement_amount ??
        body.settlement ??
        0
    );
    const settlement = parseNumericAmount(
      data.settlement ?? data.settlement_amount ?? body.settlement ?? amount
    );
    const fee = parseNumericAmount(data.fee ?? body.fee ?? 0);
    const currency = String(data.currency || body.currency || "NGN");

    const customerEmail = String(
      customer.email ||
        payer.email ||
        data.email ||
        data.customer_email ||
        data.payer_email ||
        bodyCustomer.email ||
        body.email ||
        ""
    )
      .trim()
      .toLowerCase();
    const customerName = String(
      customer.name || payer.name || data.name || bodyCustomer.name || ""
    ).trim();
    const customerAccountNumber = String(
      customer.account_number || data.account_number || bodyCustomer.account_number || ""
    ).trim();

    const status = String(
      data.status || data.payment_status || body.status || ""
    ).toLowerCase();

    const isExplicitFailureOrPending =
      /fail|declin|cancel|revers|pending|expir|refund|error/i.test(event) ||
      /fail|declin|cancel|revers|pending|expir|refund|error/i.test(status);

    // dSociopay's webhook docs show payloads both with event="payment_received" (no status)
    // and flat payloads with transaction_id/amount/settlement (no event or status).
    const isSuccessful =
      !isExplicitFailureOrPending &&
      (event === "" && status === ""
        ? amount > 0
        : event === "payment_received" ||
          event.includes("payment") ||
          event.includes("received") ||
          event.includes("credit") ||
          event.includes("deposit") ||
          event.includes("success") ||
          event.includes("paid") ||
          event.includes("complete") ||
          status === "" ||
          status === "success" ||
          status === "successful" ||
          status === "paid" ||
          status === "completed");

    if (!transactionId) {
      console.warn("[Sociopay Webhook] Missing transaction_id in payload:", rawBody.slice(0, 300));
      return NextResponse.json({ error: "Transaction ID missing" }, { status: 400 });
    }

    if (!isSuccessful) {
      console.log(
        `[Sociopay Webhook] Ignored non-success event='${event}' status='${status}' for ${transactionId}`
      );
      return NextResponse.json(
        { status: "ignored", event, transaction_id: transactionId },
        { status: 200 }
      );
    }

    const refLookups = Array.from(new Set([transactionId, secondaryRef].filter(Boolean)));
    const refOrConditions = refLookups.flatMap((ref) => [
      { reference: ref },
      { description: { contains: `[sociopay:${ref}]` } },
      { description: { contains: `[sociopay-ref:${ref}]` } },
    ]);

    // 2. Idempotency check: prevent duplicate crediting on webhook retries
    const duplicateWalletTx = await prisma.walletTransaction.findFirst({
      where: {
        status: "SUCCESS",
        OR: refOrConditions,
      },
    });

    if (duplicateWalletTx) {
      return NextResponse.json(
        { status: "duplicate", message: `Transaction ${transactionId} already processed.` },
        { status: 200 }
      );
    }

    const sociopayTag = `[sociopay:${transactionId}]`;

    // 3. Match pending WalletTransaction by Sociopay transaction_id or Paga payment_reference first
    let walletTx = await prisma.walletTransaction.findFirst({
      where: {
        OR: refOrConditions,
      },
      include: { user: true },
    });

    // Fallback A: match the customer's most recent PENDING Sociopay wallet funding by email (+ amount)
    const matchedUser = customerEmail
      ? await prisma.user.findFirst({
          where: { email: { equals: customerEmail, mode: "insensitive" } },
        })
      : null;

    if (!walletTx && matchedUser) {
      // 1st try: exact amount match on the user's most recent PENDING Sociopay deposit
      if (amount > 0) {
        walletTx = await prisma.walletTransaction.findFirst({
          where: {
            userId: matchedUser.id,
            gateway: "sociopay",
            status: "PENDING",
            amount,
          },
          orderBy: { createdAt: "desc" },
          include: { user: true },
        });
      }

      // 2nd try: most recent PENDING Sociopay deposit within 24h (handles fee/rounding differences)
      if (!walletTx) {
        const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        walletTx = await prisma.walletTransaction.findFirst({
          where: {
            userId: matchedUser.id,
            gateway: "sociopay",
            status: "PENDING",
            createdAt: { gte: twentyFourHoursAgo },
          },
          orderBy: { createdAt: "desc" },
          include: { user: true },
        });
      }
    }

    // Fallback B: if webhook omitted customer.email, auto-match only when there is a single
    // unambiguous PENDING Sociopay deposit with the exact same amount in the last 2 hours
    if (!walletTx && !matchedUser && amount > 0) {
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const recentExactMatches = await prisma.walletTransaction.findMany({
        where: {
          gateway: "sociopay",
          status: "PENDING",
          amount,
          createdAt: { gte: twoHoursAgo },
        },
        orderBy: { createdAt: "desc" },
        take: 2,
        include: { user: true },
      });
      if (recentExactMatches.length === 1) {
        walletTx = recentExactMatches[0];
      }
    }

    if (walletTx) {
      if (walletTx.status === "SUCCESS") {
        return NextResponse.json(
          { status: "duplicate", message: `Wallet transaction ${transactionId} already credited.` },
          { status: 200 }
        );
      }

      const creditAmount = amount > 0 ? amount : walletTx.amount;
      const updatedDescription = walletTx.description?.includes(sociopayTag)
        ? walletTx.description
        : `${walletTx.description || "Sociopay deposit"} ${sociopayTag}`.trim();

      const [, updatedUser] = await prisma.$transaction([
        prisma.walletTransaction.update({
          where: { id: walletTx.id },
          data: {
            status: "SUCCESS",
            amount: creditAmount,
            gateway: "sociopay",
            description: updatedDescription,
          },
        }),
        prisma.user.update({
          where: { id: walletTx.userId },
          data: {
            balance: { increment: creditAmount },
          },
        }),
      ]);

      await notifyAdmin(
        `⚡ <b>Instant Sociopay Payment Credited!</b>\n` +
          `• <b>Tx ID:</b> <code>${transactionId}</code>\n` +
          `• <b>Ref:</b> <code>${walletTx.reference}</code>\n` +
          `• <b>Amount Paid:</b> ${formatNaira(creditAmount)} (${currency})\n` +
          `• <b>Settlement:</b> ${formatNaira(settlement)} (Fee: ${formatNaira(fee)})\n` +
          `• <b>Customer:</b> ${walletTx.user?.email || customerEmail || walletTx.userId}\n` +
          `• <b>New Balance:</b> ${formatNaira(updatedUser.balance)}`
      );

      return NextResponse.json(
        { status: "success", message: `Wallet credited with ${formatNaira(creditAmount)}` },
        { status: 200 }
      );
    }

    // 4. Match Order by reference/transaction_id or by customer email + amount
    let order = await prisma.order.findFirst({
      where: {
        OR: [
          { paymentReference: transactionId },
          { orderNumber: transactionId },
          ...(data.orderId
            ? [{ orderNumber: String(data.orderId) }, { id: String(data.orderId) }]
            : []),
        ],
      },
    });

    if (!order && customerEmail) {
      order = await prisma.order.findFirst({
        where: {
          customerEmail: { equals: customerEmail, mode: "insensitive" },
          paymentGateway: "sociopay",
          status: { not: "COMPLETED" },
          ...(amount > 0 ? { totalPrice: amount } : {}),
        },
        orderBy: { createdAt: "desc" },
      });
    }

    if (order) {
      if (order.status === "COMPLETED") {
        return NextResponse.json(
          { status: "duplicate", message: `Order #${order.orderNumber} already completed.` },
          { status: 200 }
        );
      }

      const updatedOrder = await prisma.order.update({
        where: { id: order.id },
        data: {
          status: "COMPLETED",
          paymentGateway: "sociopay",
          paymentReference: transactionId,
          notes: order.notes
            ? `${order.notes} • Paid via Sociopay Webhook (${transactionId})`
            : `Paid via Sociopay Webhook (${transactionId})`,
        },
      });

      await notifyAdmin(
        `🛍️ <b>Sociopay Order Payment Verified!</b>\n` +
          `• <b>Order:</b> <code>#${order.orderNumber}</code>\n` +
          `• <b>Tx ID:</b> <code>${transactionId}</code>\n` +
          `• <b>Item:</b> ${order.productTitle}\n` +
          `• <b>Amount:</b> ${formatNaira(amount > 0 ? amount : order.totalPrice)}\n` +
          `• <b>Buyer:</b> ${order.customerEmail}\n` +
          `• <b>Status:</b> COMPLETED`
      );

      return NextResponse.json(
        { status: "success", message: `Order #${order.orderNumber} fulfilled`, data: updatedOrder },
        { status: 200 }
      );
    }

    // 5. Direct Sociopay deposit (e.g. customer transferred directly to their virtual account)
    if (matchedUser && amount > 0) {
      const [, updatedUser] = await prisma.$transaction([
        prisma.walletTransaction.create({
          data: {
            userId: matchedUser.id,
            type: "FUNDING",
            amount,
            currency: "₦",
            status: "SUCCESS",
            reference: transactionId,
            gateway: "sociopay",
            description: `Sociopay automated deposit from ${customerName || customerEmail}${
              customerAccountNumber ? ` (${customerAccountNumber})` : ""
            } ${sociopayTag}`,
          },
        }),
        prisma.user.update({
          where: { id: matchedUser.id },
          data: {
            balance: { increment: amount },
          },
        }),
      ]);

      await notifyAdmin(
        `⚡ <b>Direct Sociopay Wallet Deposit Credited!</b>\n` +
          `• <b>Tx ID:</b> <code>${transactionId}</code>\n` +
          `• <b>Amount Paid:</b> ${formatNaira(amount)} (${currency})\n` +
          `• <b>Settlement:</b> ${formatNaira(settlement)} (Fee: ${formatNaira(fee)})\n` +
          `• <b>Customer:</b> ${matchedUser.email}\n` +
          `• <b>New Balance:</b> ${formatNaira(updatedUser.balance)}`
      );

      return NextResponse.json(
        { status: "success", message: `Wallet credited with ${formatNaira(amount)}` },
        { status: 200 }
      );
    }

    console.log(
      `[Sociopay Webhook] Verified payment ${transactionId} (${customerEmail || "no email"}) had no matching user, wallet tx, or order.`
    );
    await notifyAdmin(
      `⚠️ <b>Sociopay Payment Received — Unmatched User</b>\n` +
        `• <b>Tx ID:</b> <code>${transactionId}</code>\n` +
        `• <b>Amount:</b> ${formatNaira(amount)} (${currency})\n` +
        `• <b>Email:</b> ${customerEmail || "none"}\n` +
        `• <b>Payload:</b> <code>${rawBody.slice(0, 220)}</code>`
    );
    return NextResponse.json(
      { status: "success", message: "Webhook verified and logged" },
      { status: 200 }
    );
  } catch (error) {
    console.error("[Sociopay Webhook] Exception:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Webhook handler failed",
      },
      { status: 500 }
    );
  }
}

async function notifyAdmin(message: string) {
  try {
    const { adminChatId } = getTelegramConfig();
    if (adminChatId) {
      await sendTelegramMessage(adminChatId, message);
    }
  } catch (tgErr) {
    console.warn("[Sociopay Webhook] Telegram alert error:", tgErr);
  }
}
