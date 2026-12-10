import {
  calculateGrossMarginPercent,
  calculateGrossProfitFromRow,
  calculateNetMarginPercent,
} from "@/lib/profit-margin";
import {
  buildProductOperationalMetrics,
  calculateOperationalProfit,
  calculateOtherMarketplaceCosts,
  calculateTotalLogistics,
} from "@/lib/product-operational-metrics";
import type {
  ProductAnalyticsRow,
  ProductAnalyticsTotals,
  ProductAnalyticsV3Row,
  ProductProfitability,
} from "@/types/database";

export function toProductAnalyticsRow(product: ProductProfitability): ProductAnalyticsRow {
  const grossProfit = calculateGrossProfitFromRow(product);

  return {
    productId: product.productId,
    supplierArticle: product.modelCode,
    productName: product.productName,
    revenue: product.revenue,
    quantitySold: product.unitsSold,
    productCost: product.productCost,
    marketplaceFees: product.marketplaceFees,
    marketplaceFeeStatus: product.marketplaceFeeStatus,
    /** V4 Net Profit (after tax). */
    netProfit: product.finalNetProfit,
    marginPercent: calculateGrossMarginPercent(product.revenue, grossProfit),
  };
}

export function toProductAnalyticsV3Row(product: ProductProfitability): ProductAnalyticsV3Row {
  const ops = buildProductOperationalMetrics(product);
  const feesPctOfNetSales =
    product.netSales > 0 ? (product.marketplaceFees / product.netSales) * 100 : null;
  const feesPctOfRevenue =
    product.revenue > 0 ? (product.marketplaceFees / product.revenue) * 100 : null;

  return {
    productId: product.productId,
    supplierArticle: product.modelCode,
    productName: product.productName,
    orders: product.orders,
    purchases: product.purchases,
    conversionPercent: product.conversionPercent,
    cancelled: product.cancelled,
    cancellationPercent: product.cancellationPercent,
    revenue: product.revenue,
    marketplaceFees: ops.marketplaceFees,
    salesApiWbFee: product.salesToSettlementDifference ?? 0,
    marketplaceFeeStatus: product.marketplaceFeeStatus,
    commission: product.commission,
    totalLogistics: ops.totalLogistics,
    purchaseLogistics: ops.purchaseLogistics,
    excludedLogistics: ops.excludedLogistics,
    returnLogistics: ops.returnLogistics,
    otherMarketplaceCosts: ops.otherMarketplaceCosts,
    productCost: product.productCost,
    operationalProfit: ops.operationalProfit,
    operationalMarginPercent: ops.operationalMarginPercent,
    financialNetProfit: ops.financialNetProfit,
    netUnits: product.netUnits,
    unitLogisticsCost: product.unitLogisticsCost,
    marketplaceFeesPctOfNetSales: feesPctOfNetSales,
    marketplaceFeesPctOfRevenue: feesPctOfRevenue,
    currentStock: 0,
  };
}

export function buildProductAnalyticsRows(products: ProductProfitability[]): ProductAnalyticsRow[] {
  return products
    .map(toProductAnalyticsRow)
    .sort((a, b) => b.netProfit - a.netProfit);
}

export function buildProductAnalyticsV3Rows(
  products: ProductProfitability[]
): ProductAnalyticsV3Row[] {
  return products
    .map(toProductAnalyticsV3Row)
    .sort((a, b) => b.operationalProfit - a.operationalProfit);
}

export function pickTopByNetProfit(rows: ProductAnalyticsRow[], limit = 10): ProductAnalyticsRow[] {
  return rows.slice(0, limit);
}

export function pickTopV3ByOperationalProfit(
  rows: ProductAnalyticsV3Row[],
  limit = 10
): ProductAnalyticsV3Row[] {
  return rows.slice(0, limit);
}

export function pickBottomByNetProfit(
  rows: ProductAnalyticsRow[],
  limit = 10
): ProductAnalyticsRow[] {
  return [...rows].sort((a, b) => a.netProfit - b.netProfit).slice(0, limit);
}

export function pickBottomV3ByOperationalProfit(
  rows: ProductAnalyticsV3Row[],
  limit = 10
): ProductAnalyticsV3Row[] {
  return [...rows].sort((a, b) => a.operationalProfit - b.operationalProfit).slice(0, limit);
}

/** @deprecated Use pickTopV3ByOperationalProfit */
export const pickTopV3ByNetProfit = pickTopV3ByOperationalProfit;

/** @deprecated Use pickBottomV3ByOperationalProfit */
export const pickBottomV3ByNetProfit = pickBottomV3ByOperationalProfit;

/** Sum financial validation metrics across the active product rows. */
function sumFinancialTotals(products: ProductProfitability[]) {
  return products
    .reduce(
      (acc, product) => {
        acc.revenue += product.revenue;
        acc.productCost += product.productCost;
        acc.marketplaceFees += product.marketplaceFees;
        acc.salesApiWbFee += product.salesToSettlementDifference ?? 0;
        acc.purchaseLogistics += product.purchaseLogistics;
        acc.excludedLogistics += product.excludedLogistics;
        acc.returnLogistics += product.returnLogistics;
        acc.netProfit += product.finalNetProfit;
        acc.purchaseLogisticsRows += product.purchaseLogisticsRows;
        acc.excludedLogisticsRows += product.excludedLogisticsRows;
        return acc;
      },
      {
        productCount: 0,
        revenue: 0,
        productCost: 0,
        marketplaceFees: 0,
        salesApiWbFee: 0,
        purchaseLogistics: 0,
        excludedLogistics: 0,
        returnLogistics: 0,
        netProfit: 0,
        purchaseLogisticsRows: 0,
        excludedLogisticsRows: 0,
      }
    );
}

/** Sum metrics across the active V3 product rows. */
export function buildProductAnalyticsTotals(
  products: ProductProfitability[],
  reconciliation?: {
    unallocatedLogistics?: number;
    accountLogisticsTotal?: number;
    unallocatedRevenue?: number;
    accountRevenue?: number;
    accountMarketplaceFees?: number;
    unallocatedMarketplaceFees?: number;
  }
): ProductAnalyticsTotals {
  const financial = sumFinancialTotals(products);
  financial.productCount = products.length;

  const v3Products = products;
  const v3Rollup = v3Products.reduce(
    (acc, product) => {
      acc.orders += product.orders;
      acc.purchases += product.purchases;
      acc.cancelled += product.cancelled;
      acc.commission += product.commission;
      acc.marketing += product.advertisingCampaignSpend ?? product.advertising;
      acc.totalLogistics += calculateTotalLogistics(product);
      acc.otherMarketplaceCosts += calculateOtherMarketplaceCosts(product);
      acc.operationalProfit += calculateOperationalProfit(product);
      return acc;
    },
    {
      orders: 0,
      purchases: 0,
      cancelled: 0,
      commission: 0,
      marketing: 0,
      totalLogistics: 0,
      otherMarketplaceCosts: 0,
      operationalProfit: 0,
    }
  );

  const conversionPercent =
    v3Rollup.orders > 0 ? (v3Rollup.purchases / v3Rollup.orders) * 100 : 0;
  const cancellationPercent =
    v3Rollup.orders > 0 ? (v3Rollup.cancelled / v3Rollup.orders) * 100 : 0;
  const lostOrders = v3Rollup.orders - v3Rollup.purchases;

  const v3Revenue = v3Products.reduce((sum, product) => sum + product.revenue, 0);

  return {
    ...financial,
    orders: v3Rollup.orders,
    purchases: v3Rollup.purchases,
    conversionPercent,
    cancelled: v3Rollup.cancelled,
    cancellationPercent,
    lostOrders,
    commission: v3Rollup.commission,
    marketing: v3Rollup.marketing,
    totalLogistics: v3Rollup.totalLogistics,
    otherMarketplaceCosts: v3Rollup.otherMarketplaceCosts,
    operationalProfit: v3Rollup.operationalProfit,
    operationalMarginPercent: calculateNetMarginPercent(v3Revenue, v3Rollup.operationalProfit),
    marginPercent: calculateNetMarginPercent(v3Revenue, financial.netProfit),
    unallocatedLogistics: reconciliation?.unallocatedLogistics ?? 0,
    accountLogisticsTotal: reconciliation?.accountLogisticsTotal ?? 0,
    unallocatedRevenue: reconciliation?.unallocatedRevenue ?? 0,
    accountRevenue: reconciliation?.accountRevenue ?? 0,
    accountMarketplaceFees:
      reconciliation?.accountMarketplaceFees ?? financial.marketplaceFees,
    unallocatedMarketplaceFees: reconciliation?.unallocatedMarketplaceFees ?? 0,
  };
}

/** Validates Net Profit against Financial Engine V4 (no Marketplace Fees / Acquiring re-deduction). */
export function verifyProductAnalyticsTotals(
  products: ProductProfitability[],
  totals: ProductAnalyticsTotals
): { ok: boolean; delta: number } {
  const recomputedNet = products.reduce(
    (sum, product) => sum + product.finalNetProfit,
    0
  );

  const delta = Math.abs(recomputedNet - totals.netProfit);
  return { ok: delta < 0.02, delta };
}

/** Validates operational profit rollup vs row sums. */
export function verifyProductAnalyticsOperationalTotals(
  rows: ProductAnalyticsV3Row[],
  totals: ProductAnalyticsTotals
): { ok: boolean; deltas: Record<string, number> } {
  const sum = (key: keyof ProductAnalyticsV3Row) =>
    rows.reduce((acc, row) => acc + Number(row[key]), 0);

  const deltas = {
    totalLogistics: Math.abs(sum("totalLogistics") - totals.totalLogistics),
    operationalProfit: Math.abs(sum("operationalProfit") - totals.operationalProfit),
    commission: Math.abs(sum("commission") - totals.commission),
  };

  const ok = Object.values(deltas).every((delta) => delta < 0.02);
  return { ok, deltas };
}

/** Validates V3 funnel columns reconcile with rolled-up totals. */
export function verifyProductAnalyticsV3Totals(
  rows: ProductAnalyticsV3Row[],
  totals: ProductAnalyticsTotals
): { ok: boolean; deltas: Record<string, number> } {
  const sum = (key: keyof ProductAnalyticsV3Row) =>
    rows.reduce((acc, row) => acc + Number(row[key]), 0);

  const deltas = {
    orders: Math.abs(sum("orders") - totals.orders),
    purchases: Math.abs(sum("purchases") - totals.purchases),
    cancelled: Math.abs(sum("cancelled") - totals.cancelled),
    commission: Math.abs(sum("commission") - totals.commission),
    lostOrders: Math.abs(sum("orders") - sum("purchases") - totals.lostOrders),
  };

  const ok = Object.values(deltas).every((delta) => delta < 0.02);
  return { ok, deltas };
}

/**
 * Operating Profit (before tax) − Net Profit (after tax).
 * Equals Estimated Tax on the SKU when V4 engine is used.
 */
export function reconcileFinancialVsOperational(product: ProductProfitability): number {
  return product.netProfit - (product.financingInterest ?? 0) - product.finalNetProfit;
}
