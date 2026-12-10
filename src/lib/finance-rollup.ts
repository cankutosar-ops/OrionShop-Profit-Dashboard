import {
  effectiveFinanceCategory,
  isInactiveFinanceEvidenceCategory,
  parseWbSourceSuffix,
  profitOperationTypeForRow,
  type FinanceCategory,
} from "@/lib/finance-category";
import {
  calculateMarketplaceFees,
  calculateSalesToSettlementDifference,
  calculateWbRemuneration,
} from "@/lib/marketplace-fees";
import type { WbFinance } from "@/types/database";
import type {
  FinanceExpenseTotals,
  FinanceOperationType,
  MarketplaceFeesPresentation,
} from "@/types/finance";
import { FINANCE_OPERATION_TYPES } from "@/types/finance";
export type { MarketplaceFeesPresentation };

export type FinanceCategorySummary = Record<FinanceCategory, number>;

export type ProductMarketplaceFeeParts = {
  marketplaceFees: number;
  accountAdjustments: number;
  reimbursements: number;
};

function zeroCategorySummary(): FinanceCategorySummary {
  return {
    COMMISSION: 0,
    ACQUIRING: 0,
    PPVZ_REWARD: 0,
    PPVZ_VW: 0,
    PPVZ_VW_NDS: 0,
    LOYALTY_CASHBACK_EXPENSE: 0,
    LOYALTY_CASHBACK_PARTICIPATION: 0,
    FINANCE_SERVICE_FEE: 0,
    ACQUIRING_COFINANCING_REVIEW: 0,
    LOGISTICS: 0,
    RETURN_LOGISTICS: 0,
    STORAGE: 0,
    PENALTY: 0,
    ADJUSTMENT: 0,
    COMPENSATION: 0,
    OTHER: 0,
  };
}

/**
 * Deductions are already signed by WB: positive charge, negative credit/refund.
 * raw_amount repairs older magnitude-normalized imports without rewriting data.
 * Other Finance components keep their established magnitude convention.
 */
export function financeProfitAmount(row: WbFinance, category = effectiveFinanceCategory(row)): number {
  if (category === "ADJUSTMENT") {
    return row.raw_amount != null && Number.isFinite(Number(row.raw_amount))
      ? Number(row.raw_amount)
      : Number(row.amount);
  }
  return Math.abs(Number(row.amount));
}

/** Classify documented WB loan deductions, retaining the source sign for reversals. */
export function splitWbLoanDeductions(finance: WbFinance[]) {
  let loanPrincipal = 0;
  let financingInterest = 0;
  for (const row of finance) {
    if (effectiveFinanceCategory(row) !== "ADJUSTMENT" ||
        parseWbSourceSuffix(row.source_key, row.wb_source_suffix) !== "deduction") continue;
    const description = row.description ?? "";
    if (/основного\s+долга\s+по\s+кредиту/iu.test(description)) {
      loanPrincipal += financeProfitAmount(row, "ADJUSTMENT");
    } else if (/процентов\s+по\s+кредиту/iu.test(description)) {
      financingInterest += financeProfitAmount(row, "ADJUSTMENT");
    }
  }
  return { loanPrincipal, financingInterest };
}

/** Sum finance rows by persisted (or transitional) normalized category. */
export function summarizeFinanceByCategory(finance: WbFinance[]): FinanceCategorySummary {
  const summary = zeroCategorySummary();

  for (const row of finance) {
    if (parseWbSourceSuffix(row.source_key, row.wb_source_suffix) === "for_pay") {
      continue;
    }
    const category = effectiveFinanceCategory(row);
    summary[category] += financeProfitAmount(row, category);
  }

  return summary;
}

/** Total Marketplace Fees from finance rows (shared financial engine). */
export function sumMarketplaceFeesFromFinance(finance: WbFinance[]): number {
  return calculateMarketplaceFees(finance).marketplaceFees;
}

/** Per-product marketplace fee parts — account adjustments tracked separately from marketplace fees. */
export function buildProductMarketplaceFeeParts(finance: WbFinance[]): ProductMarketplaceFeeParts {
  const marketplaceFees = calculateMarketplaceFees(finance).marketplaceFees;
  let accountAdjustments = 0;
  let reimbursements = 0;

  for (const row of finance) {
    const category = effectiveFinanceCategory(row);
    const amount = financeProfitAmount(row);

    if (category === "COMPENSATION") {
      reimbursements += amount;
      continue;
    }
    if (category === "ADJUSTMENT") {
      accountAdjustments += amount;
      continue;
    }
  }

  return { marketplaceFees, accountAdjustments, reimbursements };
}

/**
 * Roll effectiveFinanceCategory into permanent operation_type profit buckets.
 * Uses profitOperationTypeForRow — same categorization engine as marketplace fees.
 */
export function rollupCategoriesToProfitBuckets(finance: WbFinance[]): FinanceExpenseTotals {
  const byType = FINANCE_OPERATION_TYPES.reduce(
    (acc, type) => {
      acc[type] = 0;
      return acc;
    },
    {} as Record<FinanceOperationType, number>
  );

  let unclassified = 0;

  for (const row of finance) {
    if (parseWbSourceSuffix(row.source_key, row.wb_source_suffix) === "for_pay") {
      continue;
    }
    if (isInactiveFinanceEvidenceCategory(effectiveFinanceCategory(row))) {
      continue;
    }
    const opType = profitOperationTypeForRow(row);
    const amount = financeProfitAmount(row);

    if (FINANCE_OPERATION_TYPES.includes(opType)) {
      byType[opType] += amount;
    } else {
      unclassified += amount;
    }
  }

  const total = FINANCE_OPERATION_TYPES.reduce((sum, type) => sum + byType[type], 0) + unclassified;

  return { ...byType, unclassified, total };
}

export function sumFinanceByType(
  financeRecords: WbFinance[],
  type: FinanceOperationType
): number {
  return financeRecords
    .filter(
      (row) =>
        row.operation_type === type &&
        !isInactiveFinanceEvidenceCategory(effectiveFinanceCategory(row))
    )
    .reduce((sum, row) => sum + financeProfitAmount(row), 0);
}

/** Marketplace Fees presentation from persisted categories — single business rule. */
export function buildMarketplaceFeesPresentationFromFinance(
  finance: WbFinance[],
  _legacyCommission: number,
  netSales = 0,
  salesForPay = 0
): MarketplaceFeesPresentation {
  const categorySummary = summarizeFinanceByCategory(finance);
  const fees = calculateMarketplaceFees(finance);
  const remuneration = calculateWbRemuneration(finance, netSales);

  return {
    ...fees,
    wbRemuneration: remuneration.value,
    wbRemunerationPercent: remuneration.percentOfNetSales,
    wbRemunerationStatus: remuneration.status,
    salesToSettlementDifference: calculateSalesToSettlementDifference(netSales, salesForPay),
    accountAdjustments: categorySummary.ADJUSTMENT,
    reimbursements: categorySummary.COMPENSATION,
  };
}
