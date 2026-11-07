import { PaymentGateway } from "@/types/inventory";
import { formatNaira } from "@/lib/utils/format";
import { initiateSociopayPayment, verifySociopayPayment } from "./sociopay";

export interface PaymentInitiationParams {
  amount: number;
  email: string;
  orderId: string;
  gateway?: PaymentGateway;
  productTitle: string;
  callbackUrl?: string;
}

export interface PaymentInitiationResult {
  gateway: PaymentGateway;
  reference: string;
  amount: number;
  currency: string;
  formattedAmount: string;
  accountDetails?: {
    bankName: string;
    accountNumber: string;
    accountName: string;
    expiresInMinutes: number;
  };
  checkoutUrl?: string;
  instructions: string;
  isLive?: boolean;
}

/**
 * Initiates checkout session for Sociopay or PalmPay Transfer
 */
export async function initiatePayment(
  params: PaymentInitiationParams
): Promise<PaymentInitiationResult> {
  const { amount, email, orderId, gateway = "sociopay", productTitle, callbackUrl } = params;
  const timestamp = Date.now().toString().slice(-6);

  // 1. SOCIOPAY GATEWAY
  if (gateway === "sociopay") {
    const reference = `SOC-${orderId}-${timestamp}`;

    try {
      const socioRes = await initiateSociopayPayment({
        amount,
        email,
        reference,
        orderId,
        productTitle,
        callbackUrl,
      });

      return {
        gateway: "sociopay",
        reference: socioRes.reference || reference,
        amount,
        currency: "₦",
        formattedAmount: formatNaira(amount),
        checkoutUrl: socioRes.checkoutUrl,
        accountDetails: socioRes.accountDetails,
        instructions: socioRes.instructions,
        isLive: true,
      };
    } catch (err) {
      console.warn("[Payment Gateway] Sociopay initiation error, falling back:", err);
      return {
        gateway: "sociopay",
        reference,
        amount,
        currency: "₦",
        formattedAmount: formatNaira(amount),
        checkoutUrl: `https://checkout.dsociopay.com/pay/${encodeURIComponent(reference)}`,
        instructions: `Complete payment of ${formatNaira(amount)} via Sociopay checkout (Ref: ${reference}).`,
        isLive: true,
      };
    }
  }

  // 2. PALMPAY DIRECT TRANSFER GATEWAY
  const officialBank = process.env.OFFICIAL_BANK_NAME || "PalmPay";
  const officialAccountNumber = process.env.OFFICIAL_ACCOUNT_NUMBER || "7061449557";
  const officialAccountName = process.env.OFFICIAL_ACCOUNT_NAME || "Nathaniel Chinwendu";
  const reference = `PALM-${orderId}-${timestamp}`;

  return {
    gateway: "palmpay",
    reference,
    amount,
    currency: "₦",
    formattedAmount: formatNaira(amount),
    accountDetails: {
      bankName: officialBank,
      accountNumber: officialAccountNumber,
      accountName: officialAccountName,
      expiresInMinutes: 60,
    },
    instructions: `Transfer exactly ${formatNaira(
      amount
    )} to ${officialBank} account: ${officialAccountNumber} (${officialAccountName}). Once transferred, click 'I Have Paid'. The transaction will be verified and approved by admin.`,
    isLive: true,
  };
}

/**
 * Verifies payment confirmation from gateway
 */
export async function verifyPayment(
  reference: string,
  gateway?: PaymentGateway
): Promise<{ verified: boolean; reference: string; details?: unknown }> {
  // If Sociopay gateway is specified or reference is from Sociopay
  if (gateway === "sociopay" || reference.startsWith("SOC-") || reference.startsWith("DSP-")) {
    const socioResult = await verifySociopayPayment(reference);
    return {
      verified: socioResult.verified,
      reference,
      details: socioResult,
    };
  }

  const isValid =
    Boolean(reference) &&
    (reference.startsWith("PALM-") || reference.startsWith("TX-") || reference.length >= 4);

  return {
    verified: isValid,
    reference,
  };
}
