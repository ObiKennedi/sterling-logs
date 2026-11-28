"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  Wallet,
  ArrowUpRight,
  ShieldCheck,
  CheckCircle2,
  Copy,
  Check,
  Building,
  CreditCard,
  Zap,
  AlertCircle,
  Clock,
  Sparkles,
  Lock,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { formatNaira } from "@/lib/utils/format";
import { verifyCheckoutPayment } from "@/lib/api/client";
import styles from "./WalletTab.module.scss";

interface WalletTabProps {
  balance: number;
  onFundWallet: (
    amount: number,
    gateway: "sociopay" | "palmpay",
    senderName?: string
  ) => Promise<{
    reference?: string;
    checkoutUrl?: string;
    accountDetails?: {
      bankName: string;
      accountNumber: string;
      accountName: string;
    };
    instructions?: string;
  } | void>;
  onRefreshBalance?: () => Promise<void> | void;
}

const MIN_DEPOSIT_AMOUNT = 1000;
const PRESET_AMOUNTS = [1000, 5000, 10000, 25000, 50000, 100000];

export const WalletTab: React.FC<WalletTabProps> = ({
  balance,
  onFundWallet,
  onRefreshBalance,
}) => {
  const [selectedAmount, setSelectedAmount] = useState<number>(1000);
  const [customAmount, setCustomAmount] = useState<string>("1000");
  const [senderAccountName, setSenderAccountName] = useState<string>("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [selectedGateway, setSelectedGateway] = useState<"sociopay" | "palmpay">("sociopay");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [fundingSuccessMessage, setFundingSuccessMessage] = useState<string | null>(null);

  // Sociopay active session state
  const [sociopaySession, setSociopaySession] = useState<{
    reference: string;
    checkoutUrl?: string;
    accountDetails?: {
      bankName: string;
      accountNumber: string;
      accountName: string;
    };
    amount: number;
  } | null>(null);
  const [isCheckingStatus, setIsCheckingStatus] = useState<boolean>(false);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const handlePresetClick = (amount: number) => {
    setSelectedAmount(amount);
    setCustomAmount(String(amount));
    setAmountError(null);
  };

  const handleCustomChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/[^0-9]/g, "");
    setCustomAmount(val);
    const num = Number(val) || 0;
    setSelectedAmount(num);
    if (val && num < MIN_DEPOSIT_AMOUNT) {
      setAmountError(`Minimum deposit amount is ${formatNaira(MIN_DEPOSIT_AMOUNT)}.`);
    } else {
      setAmountError(null);
    }
  };

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleInitiateFunding = async () => {
    const amountToFund = Number(customAmount);
    if (!amountToFund || amountToFund < MIN_DEPOSIT_AMOUNT) {
      setAmountError(`Minimum wallet funding amount is ${formatNaira(MIN_DEPOSIT_AMOUNT)}.`);
      const inputEl = document.getElementById("customAmount");
      inputEl?.focus();
      return;
    }
    setAmountError(null);

    if (selectedGateway === "palmpay" && !senderAccountName.trim()) {
      setNameError("Please enter your account name so we know who sent what.");
      const inputEl = document.getElementById("senderAccountNameInput");
      inputEl?.focus();
      return;
    }
    setNameError(null);

    try {
      setIsProcessing(true);
      const res = await onFundWallet(
        amountToFund,
        selectedGateway,
        senderAccountName.trim() || undefined
      );

      if (selectedGateway === "sociopay") {
        if (res && res.reference) {
          setSociopaySession({
            reference: res.reference,
            checkoutUrl: res.checkoutUrl,
            accountDetails: res.accountDetails,
            amount: amountToFund,
          });
          setStatusFeedback(null);

          // Open Sociopay checkout link in a new tab if available
          if (res.checkoutUrl) {
            window.open(res.checkoutUrl, "_blank", "noopener");
          }

          setFundingSuccessMessage(
            `Sociopay session created! Complete your payment of ${formatNaira(
              amountToFund
            )} — your balance will update automatically once confirmed.`
          );
        } else {
          setFundingSuccessMessage(
            `Sociopay payment request initiated for ${formatNaira(amountToFund)}.`
          );
        }
      } else {
        setFundingSuccessMessage(
          `Fund request of ${formatNaira(
            amountToFund
          )} submitted! Admin Nathaniel Chinwendu has been notified on Telegram to verify funds sent from "${senderAccountName.trim()}" and credit your wallet.`
        );
        setSenderAccountName("");
        setTimeout(() => setFundingSuccessMessage(null), 10000);
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : "Funding initiation failed");
    } finally {
      setIsProcessing(false);
    }
  };

  const checkSociopayStatus = useCallback(
    async (silent = false) => {
      if (!sociopaySession?.reference) return false;

      try {
        if (!silent) {
          setIsCheckingStatus(true);
          setStatusFeedback(null);
        }
        const res = await verifyCheckoutPayment(sociopaySession.reference, "sociopay");

        if (res.verified) {
          setStatusFeedback("Payment verified successfully! Your wallet balance has been updated.");
          setFundingSuccessMessage(
            `Deposit of ${formatNaira(sociopaySession.amount)} confirmed and credited to your wallet!`
          );
          setSociopaySession(null);
          await onRefreshBalance?.();
          return true;
        }

        if (!silent) {
          setStatusFeedback(
            "Payment is still pending confirmation from Sociopay. If you just completed it, wait a few seconds and try again."
          );
        }
        return false;
      } catch (err) {
        if (!silent) {
          setStatusFeedback(err instanceof Error ? err.message : "Status verification failed");
        }
        return false;
      } finally {
        if (!silent) {
          setIsCheckingStatus(false);
        }
      }
    },
    [sociopaySession, onRefreshBalance]
  );

  // Auto-poll payment status every 5s while a Sociopay checkout session is active
  useEffect(() => {
    if (!sociopaySession?.reference) return;
    let attempts = 0;
    const interval = setInterval(async () => {
      attempts += 1;
      const done = await checkSociopayStatus(true);
      if (done || attempts >= 60) {
        clearInterval(interval);
      }
    }, 5000);

    return () => clearInterval(interval);
  }, [sociopaySession?.reference, checkSociopayStatus]);

  const handleVerifySociopay = () => {
    void checkSociopayStatus(false);
  };

  const amountToFund = Number(customAmount) || 0;
  const isBelowMinimum = amountToFund < MIN_DEPOSIT_AMOUNT;

  return (
    <div className={styles.walletContainer}>
      {/* Balance Hero Card */}
      <div className={styles.balanceHeroCard}>
        <div className={styles.balanceInfo}>
          <span className={styles.balanceLabel}>Total Available Naira Balance</span>
          <div className={styles.balanceNumber}>{formatNaira(balance)}</div>
          <div className={styles.balanceTrustNotice}>
            <ShieldCheck size={16} />
            <span>100% Escrow Protected • Instant 1-Click Purchase Ready</span>
          </div>
        </div>

        <div className={styles.heroActionWrapper}>
          <button
            type="button"
            className={styles.heroFundBtn}
            onClick={() => {
              const el = document.getElementById("fundingSection");
              el?.scrollIntoView({ behavior: "smooth" });
            }}
          >
            <ArrowUpRight size={18} />
            <span>Fund Wallet Now</span>
          </button>
        </div>
      </div>

      {/* Funding Success Banner */}
      {fundingSuccessMessage && (
        <div
          style={{
            padding: "16px 20px",
            borderRadius: "12px",
            background: "rgba(0, 210, 132, 0.12)",
            border: "1px solid rgba(0, 210, 132, 0.3)",
            color: "#047857",
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <CheckCircle2 size={20} />
          <span>{fundingSuccessMessage}</span>
        </div>
      )}

      {/* Sociopay Active Payment Modal / Banner */}
      {sociopaySession && (
        <div
          style={{
            padding: "20px",
            borderRadius: "12px",
            background: "linear-gradient(135deg, rgba(0, 75, 239, 0.08) 0%, rgba(0, 210, 132, 0.08) 100%)",
            border: "1px solid rgba(0, 75, 239, 0.25)",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}>
            <div>
              <span style={{ fontSize: "0.75rem", textTransform: "uppercase", fontWeight: 700, color: "#004bef" }}>
                Active Sociopay Session
              </span>
              <h4 style={{ margin: "2px 0 0 0", color: "#0b132b", fontSize: "1.1rem" }}>
                Amount: {formatNaira(sociopaySession.amount)}
              </h4>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <span style={{ fontSize: "0.8rem", color: "#64748b" }}>Ref:</span>
              <code style={{ background: "#ffffff", padding: "4px 8px", borderRadius: "4px", fontSize: "0.85rem", border: "1px solid #cbd5e1" }}>
                {sociopaySession.reference}
              </code>
              <button
                type="button"
                className={styles.presetBtn}
                style={{ padding: "4px 8px", fontSize: "0.75rem" }}
                onClick={() => copyToClipboard(sociopaySession.reference, "soc_ref")}
              >
                {copiedKey === "soc_ref" ? <Check size={12} color="#059669" /> : <Copy size={12} />}
                <span>{copiedKey === "soc_ref" ? "Copied" : "Copy"}</span>
              </button>
            </div>
          </div>

          {sociopaySession.accountDetails && (
            <div className={styles.dedicatedAccountCard}>
              <div className={styles.accountHeader}>
                <span>Bank Name</span>
                <strong style={{ color: "#0b132b", fontSize: "0.875rem" }}>
                  {sociopaySession.accountDetails.bankName}
                </strong>
              </div>
              <div className={styles.accNumberRow}>
                <span className={styles.accNumber}>
                  {sociopaySession.accountDetails.accountNumber}
                </span>
                <button
                  type="button"
                  className={styles.presetBtn}
                  style={{ padding: "6px 12px", fontSize: "0.75rem" }}
                  onClick={() =>
                    copyToClipboard(
                      sociopaySession.accountDetails?.accountNumber || "",
                      "soc_acc"
                    )
                  }
                >
                  {copiedKey === "soc_acc" ? (
                    <Check size={14} color="#059669" />
                  ) : (
                    <Copy size={14} />
                  )}
                  <span>{copiedKey === "soc_acc" ? "Copied!" : "Copy"}</span>
                </button>
              </div>
              <div className={styles.accountHeader}>
                <span>Account Name</span>
                <strong style={{ color: "#0b132b", fontSize: "0.875rem" }}>
                  {sociopaySession.accountDetails.accountName}
                </strong>
              </div>
            </div>
          )}

          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            {sociopaySession.checkoutUrl && (
              <a
                href={sociopaySession.checkoutUrl}
                target="_blank"
                rel="noopener"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "10px 18px",
                  background: "#004bef",
                  color: "#ffffff",
                  borderRadius: "9999px",
                  fontWeight: 700,
                  fontSize: "0.875rem",
                  textDecoration: "none",
                }}
              >
                <span>Open Sociopay Checkout</span>
                <ExternalLink size={15} />
              </a>
            )}

            <button
              type="button"
              onClick={handleVerifySociopay}
              disabled={isCheckingStatus}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                padding: "10px 18px",
                background: "#ffffff",
                color: "#0b132b",
                border: "1px solid #cbd5e1",
                borderRadius: "9999px",
                fontWeight: 600,
                fontSize: "0.875rem",
                cursor: "pointer",
              }}
            >
              <RefreshCw size={14} className={isCheckingStatus ? styles.spinIcon : ""} />
              <span>{isCheckingStatus ? "Checking Status..." : "Confirm & Verify Payment"}</span>
            </button>
          </div>

          {statusFeedback && (
            <div style={{ fontSize: "0.85rem", color: statusFeedback.includes("success") ? "#059669" : "#d97706", fontWeight: 600 }}>
              {statusFeedback}
            </div>
          )}
        </div>
      )}

      {/* Funding Section Grid */}
      <div id="fundingSection" className={styles.fundingSection}>
        {/* Main Funding Card */}
        <div className={styles.fundingCard}>
          <h3 className={styles.fundingCardTitle}>
            <Wallet size={20} color="#004bef" />
            Top Up Your Sterling Naira Wallet
          </h3>

          {/* STEP 1: Select Deposit Amount */}
          <div className={styles.stepBlock}>
            <div className={styles.stepHeader}>
              <span className={styles.stepBadge}>1</span>
              <h4 className={styles.stepTitle}>Select Deposit Amount</h4>
            </div>

            <p className={styles.stepSubtext}>
              Pick a quick amount or enter the exact Naira amount you want to add to your wallet.
            </p>

            {/* Quick Preset Buttons */}
            <div className={styles.presetAmountsGrid}>
              {PRESET_AMOUNTS.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  className={`${styles.presetBtn} ${
                    selectedAmount === amt ? styles.presetActive : ""
                  }`}
                  onClick={() => handlePresetClick(amt)}
                >
                  {formatNaira(amt)}
                </button>
              ))}
            </div>

            {/* Custom Amount Input */}
            <div className={styles.inputGroup} style={{ marginTop: "4px" }}>
              <label htmlFor="customAmount">
                Or Enter Custom Amount (NGN — Min {formatNaira(MIN_DEPOSIT_AMOUNT)}):
              </label>
              <div className={styles.customAmountInputWrapper}>
                <span className={styles.nairaPrefix}>₦</span>
                <input
                  id="customAmount"
                  type="text"
                  inputMode="numeric"
                  value={customAmount}
                  onChange={handleCustomChange}
                  placeholder="1000"
                />
              </div>
              {(amountError || isBelowMinimum) && (
                <div className={styles.errorMessage} style={{ marginTop: "6px" }}>
                  <AlertCircle size={14} />
                  <span>
                    {amountError || `Minimum deposit amount is ${formatNaira(MIN_DEPOSIT_AMOUNT)}.`}
                  </span>
                </div>
              )}
            </div>

            {/* Deposit Method Picker (Sociopay vs PalmPay) */}
            <div style={{ marginTop: "8px" }}>
              <label style={{ fontSize: "0.8rem", fontWeight: 700, color: "#0b132b", display: "block", marginBottom: "6px" }}>
                Select Payment Channel:
              </label>
              <div className={styles.gatewayPicker}>
                {/* Option A: Sociopay Automated Gateway */}
                <div
                  className={`${styles.gatewayCard} ${
                    selectedGateway === "sociopay" ? styles.gatewaySelected : ""
                  }`}
                  onClick={() => setSelectedGateway("sociopay")}
                >
                  <div className={styles.gatewayTitle}>
                    <CreditCard size={16} color="#004bef" />
                    Sociopay Gateway
                    <span style={{ marginLeft: "auto", fontSize: "0.65rem", padding: "2px 6px", background: "#dcfce7", color: "#15803d", borderRadius: "9999px", fontWeight: 800 }}>
                      Instant
                    </span>
                  </div>
                  <div className={styles.gatewaySub}>
                    Automated Card, USSD &amp; Bank Transfer • Auto-credits in seconds
                  </div>
                </div>

                {/* Option B: PalmPay Direct Bank Transfer */}
                <div
                  className={`${styles.gatewayCard} ${
                    selectedGateway === "palmpay" ? styles.gatewaySelected : ""
                  }`}
                  onClick={() => setSelectedGateway("palmpay")}
                >
                  <div className={styles.gatewayTitle}>
                    <Building size={16} color="#7c3aed" />
                    PalmPay Direct
                  </div>
                  <div className={styles.gatewaySub}>
                    Direct transfer to Nathaniel Chinwendu • Telegram bot approval
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* PALMPAY SPECIFIC FLOW: Transfer Details & Sender Name */}
          {selectedGateway === "palmpay" && (
            <>
              {/* STEP 2: Transfer to Receiving Account */}
              <div className={styles.stepBlock}>
                <div className={styles.stepHeader}>
                  <span className={styles.stepBadge}>2</span>
                  <h4 className={styles.stepTitle}>Transfer to Official Receiving Account</h4>
                </div>

                {isBelowMinimum ? (
                  <div className={styles.errorMessage}>
                    <AlertCircle size={14} />
                    <span>
                      Enter at least {formatNaira(MIN_DEPOSIT_AMOUNT)} above to view receiving account details.
                    </span>
                  </div>
                ) : (
                  <>
                    <div className={styles.transferAmountCallout}>
                      <span>Amount to Transfer:</span>
                      <strong>{formatNaira(amountToFund)}</strong>
                    </div>

                    <div className={styles.dedicatedAccountCard}>
                      <div className={styles.accountHeader}>
                        <span>Bank Name</span>
                        <strong style={{ color: "#0b132b", fontSize: "0.875rem" }}>PalmPay</strong>
                      </div>

                      <div className={styles.accountHeader}>
                        <span>Account Number</span>
                        <span style={{ color: "#059669", fontWeight: 700 }}>Verified Receiving</span>
                      </div>

                      <div className={styles.accNumberRow}>
                        <span className={styles.accNumber}>7061449557</span>
                        <button
                          type="button"
                          className={styles.presetBtn}
                          style={{ padding: "6px 12px", fontSize: "0.75rem" }}
                          onClick={() => copyToClipboard("7061449557", "acc_num")}
                        >
                          {copiedKey === "acc_num" ? (
                            <Check size={14} color="#059669" />
                          ) : (
                            <Copy size={14} />
                          )}
                          <span>{copiedKey === "acc_num" ? "Copied!" : "Copy"}</span>
                        </button>
                      </div>

                      <div className={styles.accountHeader}>
                        <span>Account Name</span>
                        <strong style={{ color: "#0b132b", fontSize: "0.875rem" }}>
                          Nathaniel Chinwendu
                        </strong>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* STEP 3: Demand Sender Account Name */}
              <div className={styles.stepBlock}>
                <div className={styles.stepHeader}>
                  <span className={styles.stepBadge}>3</span>
                  <h4 className={styles.stepTitle}>
                    Your Sender Account Name <span style={{ color: "#dc2626" }}>*</span>
                  </h4>
                </div>

                <p className={styles.stepSubtext}>
                  Enter the exact name on the PalmPay or bank account you sent funds from so we know who sent what.
                </p>

                <div className={styles.senderInputWrapper}>
                  <input
                    id="senderAccountNameInput"
                    type="text"
                    placeholder="e.g. Adeola Johnson or Emeka Okafor"
                    value={senderAccountName}
                    onChange={(e) => {
                      setSenderAccountName(e.target.value);
                      if (nameError) setNameError(null);
                    }}
                    className={nameError ? styles.inputError : ""}
                  />
                  {nameError && (
                    <div className={styles.errorMessage}>
                      <AlertCircle size={14} />
                      <span>{nameError}</span>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {/* SOCIOPAY SPECIFIC FLOW: Instant Checkout Notice */}
          {selectedGateway === "sociopay" && (
            <div className={styles.stepBlock}>
              <div className={styles.stepHeader}>
                <span className={styles.stepBadge}>2</span>
                <h4 className={styles.stepTitle}>Instant Checkout via Sociopay</h4>
              </div>

              <div
                style={{
                  padding: "14px 16px",
                  borderRadius: "8px",
                  background: "rgba(0, 75, 239, 0.05)",
                  border: "1px solid rgba(0, 75, 239, 0.15)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  fontSize: "0.825rem",
                  color: "#1e3a8a",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700 }}>
                  <Sparkles size={16} color="#004bef" />
                  <span>No Manual Waiting Required</span>
                </div>
                <p style={{ margin: 0, color: "#475569", lineHeight: 1.5 }}>
                  Clicking below will initiate your Sociopay payment session for{" "}
                  <strong>{formatNaira(amountToFund)}</strong>. You can pay with your ATM card, USSD, or dynamic transfer, and your wallet credits automatically!
                </p>
              </div>
            </div>
          )}

          {/* SUBMIT BUTTON */}
          <div className={styles.stepBlock}>
            <button
              type="button"
              id="submitFundRequestBtn"
              className={styles.submitFundBtn}
              onClick={handleInitiateFunding}
              disabled={isProcessing || isBelowMinimum}
              style={isBelowMinimum ? { opacity: 0.55, cursor: "not-allowed" } : undefined}
            >
              <Zap size={16} />
              <span>
                {isProcessing
                  ? "Connecting Gateway..."
                  : selectedGateway === "sociopay"
                  ? `Pay with Sociopay (${formatNaira(amountToFund)})`
                  : `I Have Paid • Submit Fund Request (${formatNaira(amountToFund)})`}
              </span>
            </button>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                fontSize: "0.775rem",
                color: "#64748b",
                textAlign: "center",
                marginTop: "4px",
              }}
            >
              <ShieldCheck size={14} color="#059669" />
              <span>
                {selectedGateway === "sociopay"
                  ? "Secured by Sociopay Multi-Rail Infrastructure & 256-bit encryption."
                  : "Admin Nathaniel Chinwendu is alerted instantly on Telegram to verify & credit your wallet."}
              </span>
            </div>
          </div>
        </div>

        {/* Right Side: Deposit Guide & Escrow Guarantee */}
        <div className={styles.guideCard}>
          <h3 className={styles.fundingCardTitle}>
            <ShieldCheck size={20} color="#059669" />
            Funding Instructions &amp; Escrow
          </h3>

          <ul className={styles.guideList}>
            <li className={styles.guideItem}>
              <span className={styles.guideNum}>1</span>
              <div className={styles.guideText}>
                <strong>Pick Your Amount</strong>
                <span>Choose any preset or enter a custom amount starting from ₦1,000.</span>
              </div>
            </li>

            <li className={styles.guideItem}>
              <span className={styles.guideNum}>2</span>
              <div className={styles.guideText}>
                <strong>Choose Sociopay or PalmPay</strong>
                <span>
                  Use <strong>Sociopay</strong> for instant auto-crediting or <strong>PalmPay</strong> for direct transfer.
                </span>
              </div>
            </li>

            <li className={styles.guideItem}>
              <span className={styles.guideNum}>3</span>
              <div className={styles.guideText}>
                <strong>Instant Credit / Telegram Match</strong>
                <span>
                  Sociopay webhook updates your balance immediately. PalmPay requests are approved by Nathaniel on Telegram.
                </span>
              </div>
            </li>

            <li className={styles.guideItem}>
              <span className={styles.guideNum}>4</span>
              <div className={styles.guideText}>
                <strong>Start Buying Logs Safely</strong>
                <span>
                  Once your wallet has funds, purchases unlock instantly into your vault with 24h escrow coverage.
                </span>
              </div>
            </li>
          </ul>

          <div
            style={{
              padding: "14px",
              borderRadius: "8px",
              background: "rgba(0, 75, 239, 0.05)",
              border: "1px solid rgba(0, 75, 239, 0.15)",
              fontSize: "0.8125rem",
              color: "#1e3a8a",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 700 }}>
              <Lock size={16} />
              <span>100% Escrow &amp; Balance Protection</span>
            </div>
            <p style={{ margin: 0, fontSize: "0.78rem", color: "#334155", lineHeight: 1.45 }}>
              Your funds are strictly held in escrow until you verify log credentials or download session cookies. Zero hidden fees, zero card transaction charges.
            </p>
          </div>

          <div
            style={{
              padding: "12px 14px",
              borderRadius: "8px",
              background: "rgba(5, 150, 105, 0.06)",
              border: "1px solid rgba(5, 150, 105, 0.2)",
              display: "flex",
              alignItems: "center",
              gap: "10px",
              fontSize: "0.8rem",
              color: "#065f46",
            }}
          >
            <Clock size={16} style={{ flexShrink: 0 }} />
            <span>Average Sociopay confirmation time is under 15 seconds.</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default WalletTab;
