import { splitWbLoanDeductions } from "@/lib/finance-rollup";
import { buildLatestCostByProductId } from "@/lib/cost-history-resolution";
import {
  buildProductMarketplaceFeeParts,
  rollupCategoriesToProfitBuckets,
  summarizeFinanceByCategory,
} from "@/lib/finance-rollup";
import {
  attributeProductFinance,
  buildProductLogisticsReconciliation,
  buildPurchaseSridSet,
  calculateNetUnits,
  calculateUnitLogisticsCost,
  stampLogisticsProductIds,
  type ProductLogisticsReconciliation,
} from "@/lib/product-logistics-attribution";
import { buildProductFunnelMetrics } from "@/lib/product-funnel-metrics";
import { computeProductCost } from "@/lib/product-cost";
import { calculateModelBNetProfit } from "@/lib/financial-engine";
import { aggregateSalesMetrics } from "@/lib/sales-metrics";
import {
  buildNetFinishedPriceFromDb,
  buildNetForPayFromDb,
  resolveNetSalesFromDb,
} from "@/lib/sales-revenue-resolution";
import {
  sumAcceptanceFromFinance,
  sumNetForPayFromFinance,
} from "@/lib/wb-settlement";
import { parseWbSourceSuffix } from "@/lib/finance-category";
import { calculateSalesToSettlementDifference } from "@/lib/marketplace-fees";
import { resolveWbAdvertisingCost } from "@/lib/wb-advertising-cost-policy";
import type {
  ProductCostHistory,
  ProductProfitability,
  ProductWithRelations,
  WbAd,
  WbFinance,
  WbOrder,
  WbSale,
} from "@/types/database";

function appendMapArray<T>(map: Map<string, T[]>, key: string | null | undefined, value: T): void {
  if (!key) return;
  const list = map.get(String(key));
  if (list) {
    list.push(value);
    return;
  }
  map.set(String(key), [value]);
}

/**
 * Advertising is indexed by product_id only.
 *
 * Indexing by supplier_article as well used to be the fallback for ad rows that
 * had no product_id. It is a cross-account hazard: article strings are only
 * unique per account (`idx_products_account_supplier_article`), so an article
 * match can attribute another account's spend to this product. Ingestion now
 * always resolves product_id against the owning account, and both
 * `fetchAdsInRange` and the wb_ads RLS policy drop unattributed rows, so the
 * fallback can only ever do harm.
 */
function indexAdsByProductId(ads: WbAd[]): Map<string, WbAd[]> {
  const byProductId = new Map<string, WbAd[]>();
  for (const ad of ads) {
    appendMapArray(byProductId, ad.product_id ? String(ad.product_id) : null, ad);
  }
  return byProductId;
}

type BuildProductProfitabilityRowsInput = {
  products: ProductWithRelations[];
  orders: WbOrder[];
  sales: WbSale[];
  finance: WbFinance[];
  ads: WbAd[];
  costHistory: ProductCostHistory[];
};

export type ProductProfitabilityBuildResult = {
  rows: ProductProfitability[];
  logisticsReconciliation: ProductLogisticsReconciliation;
  /** Σ finance for_pay with null product_id (not on any product row). */
  unallocatedRevenue: number;
  /** Σ finance for_pay across the full finance set. */
  accountRevenue: number;
  /** Canonical fee allocation control; account total remains independent. */
  attributedMarketplaceFees: number;
  unattributedMarketplaceFees: number;
  accountMarketplaceFees: number;
};

function sumForPay(finance: readonly WbFinance[]): number {
  return sumNetForPayFromFinance(finance as WbFinance[]);
}

function sumForPayNullProduct(finance: readonly WbFinance[]): number {
  return finance.reduce((sum, row) => {
    if (row.product_id) return sum;
    const suffix = parseWbSourceSuffix(row.source_key, row.wb_source_suffix);
    if (suffix !== "for_pay") return sum;
    return sum + Number(row.amount);
  }, 0);
}

/** Shared pure product profitability builder used by Dashboard and Reports. */
export function buildProductProfitabilityResult(
  input: BuildProductProfitabilityRowsInput
): ProductProfitabilityBuildResult {
  const { products, orders, sales, finance, ads, costHistory } = input;
  const productIds = new Set(products.map((product) => String(product.id)));

  const stamped = stampLogisticsProductIds(finance, sales, products);
  const accountRevenue = sumForPay(finance);
  const unallocatedRevenue = sumForPayNullProduct(finance);
  const accountFeeParts = buildProductMarketplaceFeeParts(finance);

  const scopedOrders = orders.filter((row) => productIds.has(String(row.product_id)));
  const scopedSales = sales.filter((row) => productIds.has(String(row.product_id)));
  // Logistics may gain product_id via SRID/nm_id stamp; other null-product finance stays out.
  const scopedFinance = stamped.finance.filter(
    (row) => row.product_id && productIds.has(String(row.product_id))
  );
  const scopedAds = ads.filter(
    (row) => row.product_id && productIds.has(String(row.product_id))
  );

  const ordersByProductId = new Map<string, WbOrder[]>();
  const salesByProductId = new Map<string, WbSale[]>();
  const financeByProductId = new Map<string, WbFinance[]>();
  for (const row of scopedOrders) appendMapArray(ordersByProductId, String(row.product_id), row);
  for (const row of scopedSales) appendMapArray(salesByProductId, String(row.product_id), row);
  for (const row of scopedFinance)
    appendMapArray(financeByProductId, row.product_id ? String(row.product_id) : null, row);

  const adsByProductId = indexAdsByProductId(scopedAds);
  const latestCostByProductId = buildLatestCostByProductId(costHistory, products);
  const activeProductIds = new Set([
    ...ordersByProductId.keys(),
    ...salesByProductId.keys(),
    ...financeByProductId.keys(),
    ...adsByProductId.keys(),
  ]);

  const rows = products
    .filter((product) => activeProductIds.has(String(product.id)))
    .map((product) => {
      const productId = String(product.id);
      const productOrders = ordersByProductId.get(productId) ?? [];
      const productSales = salesByProductId.get(productId) ?? [];
      const productFinance = financeByProductId.get(productId) ?? [];

      const productAds = adsByProductId.get(productId) ?? [];

      const funnel = buildProductFunnelMetrics(productOrders, productSales);
      const purchaseSrids = buildPurchaseSridSet(productSales);
      const {
        financeForBreakdown,
        purchaseLogisticsRows,
        excludedLogisticsRows,
        excludedLogistics,
      } = attributeProductFinance(productFinance, purchaseSrids);

      const salesMetrics = aggregateSalesMetrics(productSales);
      const netUnits = calculateNetUnits(salesMetrics.unitsSold, salesMetrics.unitsReturned);
      const netSales = resolveNetSalesFromDb(productSales);
      const salesForPay = buildNetForPayFromDb(productSales);
      const financeNetForPay = sumNetForPayFromFinance(financeForBreakdown);
      const productCost = computeProductCost(productSales, [], latestCostByProductId);
      const financeTotals = rollupCategoriesToProfitBuckets(financeForBreakdown);
      const categorySummary = summarizeFinanceByCategory(financeForBreakdown);
      const advertisingCost = resolveWbAdvertisingCost(productAds);
      const advertising = advertisingCost.additionalProfitDeduction;
      const feeParts = buildProductMarketplaceFeeParts(financeForBreakdown);
      const loan = splitWbLoanDeductions(financeForBreakdown);
      const adjustments = feeParts.accountAdjustments - loan.loanPrincipal - loan.financingInterest;
      const totalLogistics = financeTotals.logistics + financeTotals.return_logistics;
      const unitLogisticsCost = calculateUnitLogisticsCost(financeTotals.logistics, netUnits);
      const modelB = calculateModelBNetProfit({
        grossSales: netSales.grossSales,
        returnedSales: netSales.returnedSales,
        netSales: netSales.netSales,
        netSalesStatus: netSales.status,
        salesForPay,
        financeNetForPay,
        acquiring: categorySummary.ACQUIRING,
        logistics: totalLogistics,
        storage: financeTotals.storage,
        penalties: financeTotals.penalty,
        adjustments,
        ...loan,
        acceptance: sumAcceptanceFromFinance(financeForBreakdown),
        productCost,
        advertising,
        customerPaid: buildNetFinishedPriceFromDb(productSales),
      });

      return {
        /** Commercial Performance Revenue = Finance ppvz_for_pay (net). */
        revenue: modelB.revenue,
        productCost,
        /** Narrow Finance commission component. */
        commission: categorySummary.COMMISSION,
        logistics: financeTotals.logistics,
        returnLogistics: financeTotals.return_logistics,
        storage: financeTotals.storage,
        advertising,
        advertisingCampaignSpend: advertisingCost.campaignSpend,
        penalties: financeTotals.penalty,
        /** Account adjustments attributable to this product; fee components stay in marketplaceFees. */
        otherExpenses: adjustments,
        /** Operating Profit (before tax). */
        netProfit: modelB.netProfit,
        netSales: modelB.netSales,
        netSalesStatus: modelB.netSalesStatus,
        finalNetProfit: modelB.finalNetProfit,
        returnRate: salesMetrics.returnRate,
        unitsSold: salesMetrics.unitsSold,
        unitsReturned: salesMetrics.unitsReturned,
        netUnits,
        unitLogisticsCost,
        /** Canonical explicit Finance fee/service components for this product. */
        marketplaceFees: feeParts.marketplaceFees,
        salesToSettlementDifference: calculateSalesToSettlementDifference(
          modelB.netSales,
          salesForPay
        ),
        marketplaceFeeStatus: productFinance.length > 0 ? ("ready" as const) : ("unavailable" as const),
        accountAdjustments: adjustments,
        ...loan,
        reimbursements: feeParts.reimbursements,
        productId: String(product.id),
        modelCode: product.supplier_article,
        productName: product.name,
        categoryName: product.category?.name ?? "Uncategorized",
        brandName: product.brand?.name ?? "Unknown",
        orders: funnel.orders,
        purchases: funnel.purchases,
        conversionPercent: funnel.conversionPercent,
        cancelled: funnel.cancelled,
        cancellationPercent: funnel.cancellationPercent,
        purchaseLogistics: financeTotals.logistics,
        excludedLogistics,
        purchaseLogisticsRows,
        excludedLogisticsRows,
      };
    })
    .sort((a, b) => b.finalNetProfit - a.finalNetProfit);

  const attributedProductLogistics = rows.reduce(
    (sum, row) => sum + row.purchaseLogistics,
    0
  );

  const logisticsReconciliation = buildProductLogisticsReconciliation({
    accountLogisticsTotal: stamped.accountLogisticsTotal,
    attributedProductLogistics,
    resolvedViaSridAbs: stamped.resolvedViaSridAbs,
    resolvedViaNmIdAbs: stamped.resolvedViaNmIdAbs,
    unresolvedAbs: stamped.unresolvedAbs,
    resolvedViaSridRows: stamped.resolvedViaSridRows,
    resolvedViaNmIdRows: stamped.resolvedViaNmIdRows,
    unresolvedRows: stamped.unresolvedRows,
  });

  return {
    rows,
    logisticsReconciliation,
    unallocatedRevenue,
    accountRevenue,
    attributedMarketplaceFees: rows.reduce((sum, row) => sum + row.marketplaceFees, 0),
    unattributedMarketplaceFees:
      accountFeeParts.marketplaceFees - rows.reduce((sum, row) => sum + row.marketplaceFees, 0),
    accountMarketplaceFees: accountFeeParts.marketplaceFees,
  };
}

/** Shared pure product profitability builder used by Dashboard and Reports. */
export function buildProductProfitabilityRows(
  input: BuildProductProfitabilityRowsInput
): ProductProfitability[] {
  return buildProductProfitabilityResult(input).rows;
}
