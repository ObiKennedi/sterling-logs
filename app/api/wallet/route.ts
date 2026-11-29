import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { sendWalletFundingAlertToAdmin } from "@/lib/services/telegram";
import { formatNaira } from "@/lib/utils/format";
import { initiateSociopayPayment } from "@/lib/services/sociopay";

export const dynamic = "force-dynamic";

const MIN_DEPOSIT_AMOUNT = 1000;

/**
 * POST /api/wallet
 * Initiates a wallet deposit request.
 * Supports:
 * 1. Sociopay: Instant automated card/transfer checkout with webhook auto-credit.
 * 2. PalmPay: Direct bank transfer to Nathaniel Chinwendu with Telegram approval.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { amount, gateway = "sociopay", senderName, senderBank } = body;
    const isSocioPay = String(gateway).toLowerCase() === "sociopay";

    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount < MIN_DEPOSIT_AMOUNT) {
      return NextResponse.json(
        {
          success: false,
          error: `Minimum wallet deposit is ${formatNaira(MIN_DEPOSIT_AMOUNT)}.`,
        },
        { status: 400 }
      );
    }

    const cleanSenderName = typeof senderName === "string" ? senderName.trim() : "";
    if (!isSocioPay && !cleanSenderName) {
      return NextResponse.json(
        { success: false, error: "Sender account name is required so we know who sent what." },
        { status: 400 }
      );
    }

    // Require an authenticated user so deposits are never credited to a fallback guest account
    let session = null;
    try {
      session = await auth.api.getSession({
        headers: await headers(),
      });
    } catch {
      // Unauthenticated caller
    }

    if (!session?.user?.id || !session.user.email) {
      return NextResponse.json(
        { success: false, error: "Please log in to fund your wallet." },
        { status: 401 }
      );
    }

    const userId = session.user.id;
    const userEmail = session.user.email.trim().toLowerCase();

    // 1. SOCIOPAY AUTOMATED CHECKOUT
    if (isSocioPay) {
      const txRef = `SOC-WAL-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

      // Save pending wallet transaction
      const transaction = await prisma.walletTransaction.create({
        data: {
          userId,
          type: "FUNDING",
          amount: numericAmount,
          currency: "₦",
          status: "PENDING",
          reference: txRef,
          gateway: "sociopay",
          description: `Sociopay automated deposit of ${formatNaira(numericAmount)} for ${userEmail}`,
        },
      });

      // Initiate Sociopay payment session
      const origin = request.nextUrl.origin;
      const socioRes = await initiateSociopayPayment({
        amount: numericAmount,
        email: userEmail,
        reference: txRef,
        callbackUrl: `${origin}/dashboard`,
        productTitle: `Naira Wallet Deposit (${formatNaira(numericAmount)})`,
        metadata: {
          userId,
          transactionId: transaction.id,
          type: "WALLET_FUNDING",
        },
      });

      if (!socioRes.success || (!socioRes.checkoutUrl && !socioRes.accountDetails)) {
        await prisma.walletTransaction.update({
          where: { id: transaction.id },
          data: { status: "FAILED" },
        });
        return NextResponse.json(
          {
            success: false,
            error: socioRes.instructions || "Unable to initialize Sociopay checkout right now.",
          },
          { status: 502 }
        );
      }

      // Persist Sociopay's generated IDs so the webhook can match directly
      const sociopayTags: string[] = [];
      if (socioRes.transactionId && socioRes.transactionId !== txRef) {
        sociopayTags.push(`[sociopay:${socioRes.transactionId}]`);
      }
      if (socioRes.paymentReference) {
        sociopayTags.push(`[sociopay-ref:${socioRes.paymentReference}]`);
      }
      if (sociopayTags.length > 0) {
        await prisma.walletTransaction.update({
          where: { id: transaction.id },
          data: {
            description: `${transaction.description} ${sociopayTags.join(" ")}`,
          },
        });
      }

      return NextResponse.json({
        success: true,
        message: "Sociopay payment session initiated. Proceed to checkout to complete top-up.",
        data: {
          reference: txRef,
          amount: numericAmount,
          status: "PENDING",
          gateway: "sociopay",
          checkoutUrl: socioRes.checkoutUrl,
          accountDetails: socioRes.accountDetails,
          instructions: socioRes.instructions,
        },
      });
    }

    // 2. PALMPAY DIRECT TRANSFER
    const txRef = `TX-WAL-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const officialBank = process.env.OFFICIAL_BANK_NAME || "PalmPay";
    const officialAccountNum = process.env.OFFICIAL_ACCOUNT_NUMBER || "7061449557";
    const officialAccountName = process.env.OFFICIAL_ACCOUNT_NAME || "Nathaniel Chinwendu";

    // Create pending wallet transaction with sender name recorded in description
    await prisma.walletTransaction.create({
      data: {
        userId,
        type: "FUNDING",
        amount: numericAmount,
        currency: "₦",
        status: "PENDING",
        reference: txRef,
        gateway: "palmpay",
        description: `PalmPay transfer of ${formatNaira(numericAmount)} from "${cleanSenderName}" to ${officialBank} (${officialAccountNum})`,
      },
    });

    // Alert Nathaniel Chinwendu on Telegram
    try {
      await sendWalletFundingAlertToAdmin({
        reference: txRef,
        amount: numericAmount,
        userEmail,
        senderName: cleanSenderName,
        senderBank: senderBank || officialBank,
      });
    } catch (tgErr) {
      console.warn("[Wallet API] Telegram funding alert error:", tgErr);
    }

    return NextResponse.json({
      success: true,
      message: `Deposit request of ${formatNaira(numericAmount)} submitted. Admin alerted on Telegram to verify.`,
      data: {
        reference: txRef,
        amount: numericAmount,
        status: "PENDING",
        gateway: "palmpay",
        accountDetails: {
          bankName: officialBank,
          accountNumber: officialAccountNum,
          accountName: officialAccountName,
        },
      },
    });
  } catch (error) {
    console.error("[Wallet API] Exception:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to initiate deposit",
      },
      { status: 500 }
    );
  }
}

/**
 * GET /api/wallet
 * Returns user's transaction history
 */
export async function GET() {
  try {
    let session = null;
    try {
      session = await auth.api.getSession({
        headers: await headers(),
      });
    } catch {
      // Unauthenticated
    }

    if (!session?.user) {
      return NextResponse.json({ success: true, data: [] });
    }

    const transactions = await prisma.walletTransaction.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: "desc" },
      take: 20,
    });

    return NextResponse.json({
      success: true,
      data: transactions,
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to load transactions",
      },
      { status: 500 }
    );
  }
}
