import type { ModelBProfitMetrics, ProfitabilityV2BreakdownLine } from "@/types/database";
import {
  type NetSalesResolution,
  shareOfRevenueBasePercent,
} from "@/lib/sales-revenue-resolution";
import { DEFAULT_TAX_PERCENT } from "@/lib/smart-pricing-constants";
import { calculateEstimatedTax } from "@/lib/financial-engine-tax";
import { resolveMarketplaceFeeStatus } from "@/lib/marketplace-fee-status";
import { calculateSalesToSettlementDifference } from "@/lib/marketplace-fees";

/**
 * Commercial Performance Engine V4 (implementation).
 *
 * Public import surface: `@/lib/financial-engine`
 *
 * Sales              = Σ priceWithDisc
 * Sales-to-Settlement Difference = Sales − Sales API forPay (reconciliation)
 * Acquiring          = Σ acquiring_fee (display)
 * Revenue            = Σ ppvz_for_pay
 * Estimated Tax      = Tax% × Σ finishedPrice (historical reporting)
 * Net Profit         = Revenue − PC − Logistics − Storage − Acceptance
 *                      − Penalties − Other − Ads − Estimated Tax
 *
 * Smart Pricing uses a separate tax base (Sale − legacy Sales-to-Settlement allowance).
 * See docs/estimated-tax-models.md — do not unify.
 */

export type ModelBTaxParams = {
  taxPercent?: number;
  taxObject?: ModelBProfitMetrics["taxObject"];
  taxCalculationStatus?: ModelBProfitMetrics["taxCalculationStatus"];
  taxBase?: number;
  taxDeductibleExpenses?: number;
  estimatedTaxOverride?: number;
  /**
   * Tax base passed to calculateEstimatedTax.
   * Reporting: Σ finishedPrice. Smart Pricing unit path: Sale − legacy Sales-to-Settlement allowance.
   */
  customerPaid?: number;
};

export function calculateModelBNetProfit(
  params: {
    grossSales: number;
    returnedSales: number;
    netSales: number;
    netSalesStatus: ModelBProfitMetrics["netSalesStatus"];
    salesForPay: number;
    financeNetForPay: number;
    acquiring: number;
    logistics: number;
    storage: number;
    penalties: number;
    adjustments: number;
    loanPrincipal?: number;
    financingInterest?: number;
    acceptance: number;
    productCost: number;
    advertising: number;
  } & ModelBTaxParams
): ModelBProfitMetrics {
  const taxPercent =
    params.taxPercent !== undefined && Number.isFinite(params.taxPercent)
      ? Math.max(0, params.taxPercent)
      : DEFAULT_TAX_PERCENT;

  const customerPaid =
    params.customerPaid !== undefined && Number.isFinite(params.customerPaid)
      ? params.customerPaid
      : 0;

  const salesToSettlementDifference = calculateSalesToSettlementDifference(
    params.netSales,
    params.salesForPay
  );
  const revenue = params.financeNetForPay;

  const { loanPrincipal = 0, financingInterest = 0 } = params;
  const sellerPayout =
    revenue -
    params.logistics -
    params.storage -
    params.acceptance -
    params.penalties -
    params.adjustments - loanPrincipal - financingInterest;

  const estimatedTax =
    params.estimatedTaxOverride !== undefined && Number.isFinite(params.estimatedTaxOverride)
      ? Math.max(0, params.estimatedTaxOverride)
      : calculateEstimatedTax(customerPaid, taxPercent);
  const afterTaxPayout = sellerPayout - estimatedTax;

  const operatingProfit =
    revenue -
    params.productCost -
    params.logistics -
    params.storage -
    params.acceptance -
    params.penalties -
    params.adjustments -
    params.advertising;

  const finalNetProfit = operatingProfit - financingInterest - estimatedTax;

  return {
    grossSales: params.grossSales,
    returnedSales: params.returnedSales,
    netSales: params.netSales,
    netSalesStatus: params.netSalesStatus,
    commission: salesToSettlementDifference,
    marketplaceFee: salesToSettlementDifference,
    salesToSettlementDifference,
    marketplaceFeeStatus: resolveMarketplaceFeeStatus(
      params.netSalesStatus,
      salesToSettlementDifference
    ),
    acquiring: params.acquiring,
    revenue,
    logistics: params.logistics,
    storage: params.storage,
    penalties: params.penalties,
    adjustments: params.adjustments,
    loanPrincipal,
    financingInterest,
    acceptance: params.acceptance,
    productCost: params.productCost,
    advertising: params.advertising,
    netProfit: operatingProfit,
    sellerPayout,
    operatingProfit,
    taxPercent,
    taxObject: params.taxObject,
    taxCalculationStatus: params.taxCalculationStatus,
    taxBase: params.taxBase,
    taxDeductibleExpenses: params.taxDeductibleExpenses,
    customerPaid,
    estimatedTax,
    afterTaxPayout,
    finalNetProfit,
  };
}

export function buildModelBProfitMetrics(
  netSales: NetSalesInput,
  components: {
    salesForPay: number;
    financeNetForPay: number;
    acquiring: number;
    logistics: number;
    storage: number;
    penalties: number;
    adjustments: number;
    acceptance: number;
    loanPrincipal?: number;
    financingInterest?: number;
    productCost: number;
    advertising: number;
    customerPaid: number;
    taxPercent?: number;
    taxObject?: ModelBProfitMetrics["taxObject"];
    taxCalculationStatus?: ModelBProfitMetrics["taxCalculationStatus"];
    taxBase?: number;
    taxDeductibleExpenses?: number;
    estimatedTaxOverride?: number;
  }
): ModelBProfitMetrics {
  const resolved =
    typeof netSales === "number"
      ? {
          grossSales: netSales,
          returnedSales: 0,
          netSales,
          status: "ready" as const,
        }
      : netSales;

  return calculateModelBNetProfit({
    grossSales: resolved.grossSales,
    returnedSales: resolved.returnedSales,
    netSales: resolved.netSales,
    netSalesStatus: resolved.status,
    salesForPay: components.salesForPay,
    financeNetForPay: components.financeNetForPay,
    acquiring: components.acquiring,
    logistics: components.logistics,
    storage: components.storage,
    penalties: components.penalties,
    adjustments: components.adjustments,
    loanPrincipal: components.loanPrincipal,
    financingInterest: components.financingInterest,
    acceptance: components.acceptance,
    productCost: components.productCost,
    advertising: components.advertising,
    customerPaid: components.customerPaid,
    taxPercent: components.taxPercent,
    taxObject: components.taxObject,
    taxCalculationStatus: components.taxCalculationStatus,
    taxBase: components.taxBase,
    taxDeductibleExpenses: components.taxDeductibleExpenses,
    estimatedTaxOverride: components.estimatedTaxOverride,
  });
}

type NetSalesInput = number | NetSalesResolution;

export function calculateModelBMarginPercent(sales: number, netProfit: number): number {
  if (sales <= 0) return 0;
  return (netProfit / sales) * 100;
}

export function shareOfNetSalesPercent(netSales: number, amount: number): number {
  return shareOfRevenueBasePercent(netSales, amount);
}

/** @deprecated Use shareOfNetSalesPercent */
export function shareOfSalesPercent(netSales: number, amount: number): number {
  return shareOfNetSalesPercent(netSales, amount);
}

export function buildModelBBreakdownLines(
  metrics: ModelBProfitMetrics
): ProfitabilityV2BreakdownLine[] {
  return [
    {
      key: "revenue",
      label: "Revenue",
      amount: metrics.revenue,
      detail: "Finance Σ ppvz_for_pay",
    },
    {
      key: "logistics",
      label: "Logistics",
      amount: metrics.logistics,
      isDeduction: true,
      detail: "Finance logistics",
    },
    {
      key: "storage",
      label: "Storage",
      amount: metrics.storage,
      isDeduction: true,
      detail: "Finance storage",
    },
    {
      key: "acceptance",
      label: "Acceptance",
      amount: metrics.acceptance,
      isDeduction: true,
      detail: "Finance acceptance",
    },
    {
      key: "penalties",
      label: "Penalties",
      amount: metrics.penalties,
      isDeduction: true,
      detail: "Finance penalties",
    },
    {
      key: "adjustments",
      label: "Other Marketplace Expenses",
      amount: metrics.adjustments,
      isDeduction: true,
      detail: "Finance adjustments / other holds",
    },
    {
      key: "productCost",
      label: "Product Cost",
      amount: metrics.productCost,
      isDeduction: true,
      detail: "Product cost",
    },
    {
      key: "advertising",
      label: "Advertising",
      amount: metrics.advertising,
      isDeduction: true,
      detail: "Advertising spend",
    },
    {
      key: "estimatedTax",
      label: "Estimated Tax",
      amount: metrics.estimatedTax,
      isDeduction: true,
      detail: metrics.taxCalculationStatus === "READY" &&
        metrics.taxObject === "USN_INCOME_MINUS_EXPENSES"
        ? `${metrics.taxPercent}% × (${(metrics.customerPaid ?? 0).toLocaleString("ru-RU")} ₽ income − ${(metrics.taxDeductibleExpenses ?? 0).toLocaleString("ru-RU")} ₽ verified deductible expenses)`
        : `${metrics.taxPercent}% × Σ finishedPrice (${metrics.customerPaid.toLocaleString("ru-RU")} ₽ customer paid)`,
    },
    {
      key: "salesToSettlementDifference",
      label: "WB Fee (informational)",
      amount: metrics.salesToSettlementDifference ?? metrics.marketplaceFee ?? metrics.commission,
      detail: "Net Sales − net Sales API forPay — already reflected before Revenue",
    },
    {
      key: "acquiring",
      label: "Acquiring (informational)",
      amount: metrics.acquiring,
      detail: "Already reflected before Revenue — not deducted again in Net Profit",
    },
    {
      key: "financingInterest",
      label: "Financing Expense (Loan Interest)",
      amount: metrics.financingInterest ?? 0,
    },
    {
      key: "finalNetProfit",
      label: "Net Profit",
      amount: metrics.finalNetProfit,
      isTotal: true,
      detail:
        "Operating Profit − Financing Expense − Estimated Tax",
    },
  ];
}

export function verifyModelBFinalProfitArithmetic(metrics: ModelBProfitMetrics): number {
  const manual =
    metrics.revenue -
    metrics.productCost -
    metrics.logistics -
    metrics.storage -
    metrics.acceptance -
    metrics.penalties -
    metrics.adjustments -
    metrics.advertising -
    (metrics.financingInterest ?? 0) -
    metrics.estimatedTax;
  return manual - metrics.finalNetProfit;
}

/** @deprecated Use verifyModelBFinalProfitArithmetic */
export function verifyModelBProfitArithmetic(metrics: ModelBProfitMetrics): number {
  const manual =
    metrics.revenue -
    metrics.productCost -
    metrics.logistics -
    metrics.storage -
    metrics.acceptance -
    metrics.penalties -
    metrics.adjustments -
    metrics.advertising;
  return manual - metrics.operatingProfit;
}
