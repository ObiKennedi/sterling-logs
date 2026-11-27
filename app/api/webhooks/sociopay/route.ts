import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getTelegramConfig, sendTelegramMessage } from "@/lib/services/telegram";
import { formatNaira } from "@/lib/utils/format";

export const dynamic = "force-dynamic";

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
 * Receives automated real-time transaction notifications from Sociopay.
 * Automatically credits user Naira wallets and fulfills orders.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);

    if (!body) {
      return NextResponse.json({ success: false, error: "Empty payload" }, { status: 400 });
    }

    console.log("[Sociopay Webhook] Received payload:", JSON.stringify(body));

    // Extract transaction details from various common payload structures
    const event = body.event || body.type || body.action || "payment.success";
    const data = body.data || body.payload || body;

    const reference =
      data.reference ||
      data.transaction_id ||
      data.tx_ref ||
      data.txRef ||
      data.transaction_reference ||
      body.reference;

    const rawAmount = data.amount || body.amount || 0;
    const amount = Number(rawAmount);

    const status = (
      data.status ||
      data.payment_status ||
      body.status ||
      ""
    ).toLowerCase();

    const isSuccessful =
      event.includes("success") ||
      event.includes("paid") ||
      status === "success" ||
      status === "successful" ||
      status === "paid" ||
      status === "completed";

    if (!reference) {
      console.warn("[Sociopay Webhook] Missing reference in payload");
      return NextResponse.json({ success: false, error: "Reference missing" }, { status: 400 });
    }

    if (!isSuccessful) {
      console.log(`[Sociopay Webhook] Transaction ${reference} status is '${status}' (not successful). No action taken.`);
      return NextResponse.json({ success: true, message: `Ignored status: ${status}` });
    }

    // 1. Check if this is a Wallet Funding transaction
    const walletTx = await prisma.walletTransaction.findFirst({
      where: {
        OR: [
          { reference: reference },
          { reference: { startsWith: reference } },
        ],
      },
      include: { user: true },
    });

    if (walletTx) {
      if (walletTx.status === "SUCCESS") {
        return NextResponse.json({
          success: true,
          message: `Wallet transaction ${reference} already credited.`,
        });
      }

      const creditAmount = amount > 0 ? amount : walletTx.amount;

      // Atomically mark transaction as SUCCESS and increment user balance
      const [, updatedUser] = await prisma.$transaction([
        prisma.walletTransaction.update({
          where: { id: walletTx.id },
          data: {
            status: "SUCCESS",
            gateway: "sociopay",
          },
        }),
        prisma.user.update({
          where: { id: walletTx.userId },
          data: {
            balance: {
              increment: creditAmount,
            },
          },
        }),
      ]);

      // Alert Nathaniel Chinwendu on Telegram
      try {
        const { adminChatId } = getTelegramConfig();
        if (adminChatId) {
          await sendTelegramMessage(
            adminChatId,
            `⚡ <b>Instant Sociopay Payment Credited!</b>\n` +
              `• <b>Ref:</b> <code>${reference}</code>\n` +
              `• <b>Amount:</b> ${formatNaira(creditAmount)}\n` +
              `• <b>Customer:</b> ${walletTx.user?.email || walletTx.userId}\n` +
              `• <b>New Balance:</b> ${formatNaira(updatedUser.balance)}\n` +
              `• <b>Gateway:</b> Sociopay Automated`
          );
        }
      } catch (tgErr) {
        console.warn("[Sociopay Webhook] Telegram alert error:", tgErr);
      }

      return NextResponse.json({
        success: true,
        message: `Wallet credited with ${formatNaira(creditAmount)}`,
      });
    }

    // 2. Check if this is an Order Payment
    const order = await prisma.order.findFirst({
      where: {
        OR: [
          { paymentReference: reference },
          { orderNumber: reference },
          ...(data.orderId ? [{ orderNumber: data.orderId }, { id: data.orderId }] : []),
        ],
      },
    });

    if (order) {
      const updatedOrder = await prisma.order.update({
        where: { id: order.id },
        data: {
          status: "COMPLETED",
          paymentGateway: "sociopay",
          paymentReference: reference,
          notes: order.notes
            ? `${order.notes} • Paid via Sociopay Instant Webhook`
            : "Paid via Sociopay Instant Webhook",
        },
      });

      // Alert Admin on Telegram
      try {
        const { adminChatId } = getTelegramConfig();
        if (adminChatId) {
          await sendTelegramMessage(
            adminChatId,
            `🛍️ <b>Sociopay Order Payment Verified!</b>\n` +
              `• <b>Order:</b> <code>#${order.orderNumber}</code>\n` +
              `• <b>Item:</b> ${order.productTitle}\n` +
              `• <b>Amount:</b> ${formatNaira(order.totalPrice)}\n` +
              `• <b>Buyer:</b> ${order.customerEmail}\n` +
              `• <b>Status:</b> COMPLETED (Credentials Delivered)`
          );
        }
      } catch (tgErr) {
        console.warn("[Sociopay Webhook] Telegram order alert error:", tgErr);
      }

      return NextResponse.json({
        success: true,
        message: `Order #${order.orderNumber} fulfilled via Sociopay`,
        data: updatedOrder,
      });
    }

    console.log(`[Sociopay Webhook] Transaction ${reference} received but no matching order or wallet found.`);
    return NextResponse.json({
      success: true,
      message: "Webhook processed, reference logged",
    });
  } catch (error) {
    console.error("[Sociopay Webhook] Exception:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Webhook handler failed",
      },
      { status: 500 }
    );
  }
}

