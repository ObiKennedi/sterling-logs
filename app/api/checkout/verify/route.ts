import { NextRequest, NextResponse } from "next/server";
import { verifyPayment } from "@/lib/services/payment";
import { prisma } from "@/lib/prisma";
import { getTelegramConfig, sendTelegramMessage } from "@/lib/services/telegram";
import { formatNaira } from "@/lib/utils/format";
import { PaymentGateway } from "@/types/inventory";

export const dynamic = "force-dynamic";

/**
 * GET or POST /api/checkout/verify
 * Verifies a transaction reference with Sociopay or PalmPay and reconciles the database.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const reference = searchParams.get("reference") || searchParams.get("ref");
  const gateway = (searchParams.get("gateway") || "sociopay") as PaymentGateway;

  if (!reference) {
    return NextResponse.json({ success: false, error: "Payment reference is required" }, { status: 400 });
  }

  return handleVerification(reference, gateway);
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const reference = body.reference || body.ref;
    const gateway = (body.gateway || "sociopay") as PaymentGateway;

    if (!reference) {
      return NextResponse.json({ success: false, error: "Payment reference is required" }, { status: 400 });
    }

    return handleVerification(reference, gateway);
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Verification failed" },
      { status: 500 }
    );
  }
}

async function handleVerification(reference: string, gateway: PaymentGateway) {
  try {
    const isSociopay =
      gateway === "sociopay" || reference.startsWith("SOC-") || reference.startsWith("DSP-");

    // Sociopay confirms payments exclusively via POST /api/webhooks/sociopay.
    // Never auto-credit an unpaid Sociopay reference on client polling — only report DB status.
    if (isSociopay) {
      const walletTx = await prisma.walletTransaction.findFirst({
        where: {
          OR: [
            { reference },
            { description: { contains: `[sociopay:${reference}]` } },
          ],
        },
      });

      if (walletTx) {
        const isPaid = walletTx.status === "SUCCESS";
        return NextResponse.json({
          success: true,
          verified: isPaid,
          type: "wallet",
          status: walletTx.status,
          message: isPaid
            ? "Payment confirmed by Sociopay and wallet credited."
            : "Payment is still awaiting Sociopay webhook confirmation.",
          reference,
          gateway: "sociopay",
        });
      }

      const order = await prisma.order.findFirst({
        where: {
          OR: [{ paymentReference: reference }, { orderNumber: reference }],
        },
      });

      if (order) {
        const isPaid = order.status === "COMPLETED";
        return NextResponse.json({
          success: true,
          verified: isPaid,
          type: "order",
          status: order.status,
          message: isPaid
            ? "Order payment confirmed by Sociopay."
            : "Order payment is still awaiting Sociopay webhook confirmation.",
          reference,
          gateway: "sociopay",
        });
      }

      return NextResponse.json({
        success: true,
        verified: false,
        status: "PENDING",
        message: "Payment not yet confirmed by Sociopay webhook.",
        reference,
        gateway: "sociopay",
      });
    }

    const verification = await verifyPayment(reference, gateway);

    if (verification.verified) {
      // Reconcile Wallet Transaction
      const walletTx = await prisma.walletTransaction.findFirst({
        where: { reference },
        include: { user: true },
      });

      if (walletTx && walletTx.status !== "SUCCESS") {
        const [, updatedUser] = await prisma.$transaction([
          prisma.walletTransaction.update({
            where: { id: walletTx.id },
            data: { status: "SUCCESS" },
          }),
          prisma.user.update({
            where: { id: walletTx.userId },
            data: {
              balance: { increment: walletTx.amount },
            },
          }),
        ]);

        try {
          const { adminChatId } = getTelegramConfig();
          if (adminChatId) {
            await sendTelegramMessage(
              adminChatId,
              `✅ <b>Payment Verified via Gateway Check!</b>\n` +
                `• <b>Ref:</b> <code>${reference}</code>\n` +
                `• <b>Amount:</b> ${formatNaira(walletTx.amount)}\n` +
                `• <b>User:</b> ${walletTx.user?.email || walletTx.userId}\n` +
                `• <b>Balance:</b> ${formatNaira(updatedUser.balance)}`
            );
          }
        } catch {
          // Telegram alert non-blocking
        }

        return NextResponse.json({
          success: true,
          verified: true,
          type: "wallet",
          message: "Transaction verified and wallet credited.",
          reference,
        });
      }

      // Reconcile Order
      const order = await prisma.order.findFirst({
        where: {
          OR: [{ paymentReference: reference }, { orderNumber: reference }],
        },
      });

      if (order && order.status !== "COMPLETED") {
        await prisma.order.update({
          where: { id: order.id },
          data: { status: "COMPLETED" },
        });

        return NextResponse.json({
          success: true,
          verified: true,
          type: "order",
          message: "Order payment verified and completed.",
          reference,
        });
      }
    }

    return NextResponse.json({
      success: true,
      verified: verification.verified,
      reference,
      gateway,
    });
  } catch (error) {
    console.error("[Checkout Verify API] Error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Verification exception",
      },
      { status: 500 }
    );
  }
}

