"use client";
import { DashboardOrdersSection } from "@/components/dashboard/dashboard-orders-section";

import type { ReactNode } from "react";
import type { BrandFinanceNotice } from "@/lib/dashboard-finance-scope";
import { MetricCard } from "@/components/dashboard/metric-card";
import { formatKpiCount, formatKpiCurrency, formatKpiPercent } from "@/lib/kpi-format";
import { KPI_ICONS } from "@/lib/kpi-icons";
import { shareOfNetSalesPercent } from "@/lib/financial-engine";
import { calculatePotentialProfitNoReturns } from "@/lib/potential-profit-no-returns";
import { isNetSalesReady } from "@/lib/sales-revenue-resolution";
import { sanitizeUnavailableReason, TEMPORARILY_UNAVAILABLE } from "@/lib/user-facing-errors";
import type {
  ModelBProfitMetrics,
  OrdersPurchasesKpis,
  QuantityMetrics,
} from "@/types/database";
import type { MarketplaceFeesPresentation } from "@/types/finance";

/** Shared expense icon language — never resembles income. */
const EXPENSE_ICON = "from-rose-500/20 to-rose-500/5 text-rose-700 dark:text-rose-400";
const EXPENSE_VALUE = "text-rose-700 dark:text-rose-300";

/** Distinct treatment for analytical scenario cards (not accounting KPIs). */
const SIMULATION_CARD =
  "border-dashed border-amber-500/35 bg-amber-500/[0.04] ring-1 ring-amber-500/20";

type DashboardProfitSectionProps = {
  orderScope?: {companyId:string;accountId:string;brandId?:string;from:string;to:string};
  financeRevenueAvailable?: boolean;
  historicalSalesRows?: number;
  brandFinanceNotice?: BrandFinanceNotice;
  modelB: ModelBProfitMetrics;
  marketplaceFees: MarketplaceFeesPresentation;
  quantities: QuantityMetrics;
  kpis: OrdersPurchasesKpis;
  totalOrdersCount: number;
  isEmptyPeriod: boolean;
};

function KpiSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function profitVariant(
  value: number,
  ready: boolean,
  isEmptyPeriod: boolean
): "default" | "success" | "danger" {
  if (isEmptyPeriod || !ready) return "default";
  if (value > 0) return "success";
  if (value < 0) return "danger";
  return "default";
}

export function DashboardProfitSection({
  orderScope,
  financeRevenueAvailable,
  historicalSalesRows = 0,
  brandFinanceNotice,
  modelB,
  marketplaceFees,
  quantities,
  kpis,
  totalOrdersCount,
  isEmptyPeriod,
}: DashboardProfitSectionProps) {
  const emptyValue = "—";
  const revenueReady = isNetSalesReady(modelB.netSalesStatus);
  const expenseTaxUnverified = modelB.taxObject === "USN_INCOME_MINUS_EXPENSES" && modelB.taxCalculationStatus !== "READY" && modelB.taxCalculationStatus !== "OWNER_APPROVED_ESTIMATE";
  const afterTaxReady = revenueReady && !expenseTaxUnverified;

  const formatMoney = (value: number) => (isEmptyPeriod ? emptyValue : formatKpiCurrency(value));
  const formatRate = (value: number) => (isEmptyPeriod ? emptyValue : formatKpiPercent(value));
  const formatMoneyOrPending = (value: number) => {
    if (isEmptyPeriod) return emptyValue;
    if (!revenueReady) return TEMPORARILY_UNAVAILABLE;
    return formatKpiCurrency(value);
  };

  /** Commercial Performance Net Sales (same base as Gross / Returned Sales). */
  const displayNetSales = modelB.netSales;
  const wbFee =
    modelB.salesToSettlementDifference ?? modelB.marketplaceFee ?? modelB.commission;
  const wbFeeUnavailable = modelB.marketplaceFeeStatus === "unavailable";

  const shareOfEngineSales = (amount: number) => {
    if (isEmptyPeriod || !revenueReady || modelB.netSales <= 0) return emptyValue;
    return formatKpiPercent(shareOfNetSalesPercent(modelB.netSales, amount));
  };

  const expenseProps = {
    iconClassName: EXPENSE_ICON,
    valueClassName: EXPENSE_VALUE,
  } as const;

  const noReturnsScenario = calculatePotentialProfitNoReturns({
    grossSales: modelB.grossSales,
    // Keep the actual Finance Revenue basis. Sales API forPay is a
    // reconciliation source, not the basis for a returns-only scenario.
    marketplaceFee: modelB.netSales - modelB.revenue,
    productCost: modelB.productCost,
    logistics: modelB.logistics,
    storage: modelB.storage,
    acceptance: modelB.acceptance,
    penalties: modelB.penalties,
    adjustments: modelB.adjustments,
    financingInterest: modelB.financingInterest,
    advertising: modelB.advertising,
    estimatedTax: modelB.estimatedTax,
    currentNetProfit: modelB.finalNetProfit,
  });


  return (
    <KpiSection
      title="Commercial Performance"
      description="Gross → returns → net sales → revenue → expenses → profit for the selected date range"
    >
      {orderScope && <DashboardOrdersSection kpis={kpis} scope={orderScope} />}
      {historicalSalesRows > 0 && <p className="text-xs text-muted-foreground">Historical sales and returns are sourced from weekly WB reports. Sales API settlement differences and full order history are not verified for this source.</p>}
      {brandFinanceNotice && (
        <div className="rounded-xl border border-warning/30 bg-warning/5 px-4 py-3 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">Brand profit before unallocated account costs</p>
          <p>Finance records without a product link are excluded from this brand. Full account totals retain them; no costs are allocated automatically.</p>
          <details className="mt-2">
            <summary className="cursor-pointer">Unallocated account costs · {brandFinanceNotice.rows} records</summary>
            <p className="mt-2">Logistics: {formatKpiCurrency(brandFinanceNotice.logistics)} · Storage: {formatKpiCurrency(brandFinanceNotice.storage)} · Penalties: {formatKpiCurrency(brandFinanceNotice.penalties)} · Adjustments: {formatKpiCurrency(brandFinanceNotice.adjustments)}</p>
          </details>
        </div>
      )}
      <div className="space-y-4">
        {/* Continuous money-flow story — one grid, equal card language */}
        <div className="grid auto-rows-fr gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          <MetricCard
            title="Gross Sales"
            value={formatMoneyOrPending(modelB.grossSales)}
            subtitle={
              revenueReady
                ? `${formatKpiCount(quantities.unitsSold)} units sold`
                : sanitizeUnavailableReason(undefined, "Awaiting sales data")
            }
            hint="Merchandise sales amount for completed sales before subtracting Returned Sales."
            icon={KPI_ICONS.purchases}
            variant="default"
          />
          <MetricCard
            title="Returned Sales"
            value={formatMoneyOrPending(modelB.returnedSales)}
            subtitle={
              revenueReady
                ? `${formatKpiCount(quantities.unitsReturned)} units · Return rate ${formatRate(kpis.returnRate)}`
                : sanitizeUnavailableReason(undefined, "Awaiting sales data")
            }
            hint="Sales value associated with returns in the period (same Commercial Performance base as Gross Sales)."
            icon={KPI_ICONS.returns}
            variant="warning"
          />
          <MetricCard
            title="Net Sales"
            value={formatMoneyOrPending(displayNetSales)}
            subtitle={
              revenueReady
                ? "Gross Sales − Returned Sales"
                : sanitizeUnavailableReason(undefined, "Awaiting sales data")
            }
            hint="Merchandise sales after returns under Commercial Performance (Gross Sales − Returned Sales)."
            icon={KPI_ICONS.revenue}
            variant="default"
          />
          <MetricCard
            title="Revenue"
            value={(financeRevenueAvailable ?? revenueReady) ? formatMoney(modelB.revenue) : TEMPORARILY_UNAVAILABLE}
            subtitle={!revenueReady && financeRevenueAvailable ? "Stored Finance revenue" : `${shareOfEngineSales(modelB.revenue)} of Net Sales`}
            hint="Seller marketplace payable amount for the period — distinct from Gross Sales and Net Sales."
            icon={KPI_ICONS.revenue}
            variant="success"
          />

          <MetricCard
            title="WB Fee"
            value={wbFeeUnavailable ? "Unavailable for this source" : formatMoney(wbFee)}
            subtitle={wbFeeUnavailable ? "Sales API forPay is not verified for this period" : `${shareOfEngineSales(wbFee)} of Net Sales`}
            hint={wbFeeUnavailable
              ? "WB Fee requires Net Sales minus net Sales API forPay. Weekly report sales do not provide verified Sales API forPay. Finance commission and other fee components remain available in Fee calculation details; they are not a substitute for this reconciliation."
              : "Net Sales minus net Sales API forPay for the selected period. Calculated from each persisted sale and return. Already reflected before Revenue and not deducted again from Net Profit."}
            icon={KPI_ICONS.commission}
            {...expenseProps}
          />
          <MetricCard
            title="Product Cost"
            value={formatMoney(modelB.productCost)}
            subtitle={`${shareOfEngineSales(modelB.productCost)} of sales`}
            icon={KPI_ICONS.cost}
            {...expenseProps}
          />
          <MetricCard
            title="Logistics"
            value={formatMoney(modelB.logistics)}
            subtitle={`${shareOfEngineSales(modelB.logistics)} of sales`}
            icon={KPI_ICONS.logistics}
            {...expenseProps}
          />
          <MetricCard
            title="Storage"
            value={formatMoney(modelB.storage)}
            subtitle={`${shareOfEngineSales(modelB.storage)} of sales`}
            icon={KPI_ICONS.storage}
            {...expenseProps}
          />
          <MetricCard
            title="Acceptance"
            value={formatMoney(modelB.acceptance)}
            subtitle={`${shareOfEngineSales(modelB.acceptance)} of sales`}
            hint="Finance acceptance operations."
            icon={KPI_ICONS.storage}
            {...expenseProps}
          />
          <MetricCard
            title="Penalties"
            value={formatMoney(modelB.penalties)}
            subtitle={`${shareOfEngineSales(modelB.penalties)} of sales`}
            icon={KPI_ICONS.penalties}
            {...expenseProps}
          />
          <MetricCard
            title="Adjustments"
            value={formatMoney(modelB.adjustments)}
            subtitle={`${shareOfEngineSales(modelB.adjustments)} of sales${modelB.adjustments < 0 ? " · Net credit" : ""}`}
            hint="Finance deductions net of credits and refunds. Includes billed advertising, subscriptions and other WB holds. Campaign statistics are informational and are not deducted again."
            icon={KPI_ICONS.adjustments}
            {...expenseProps}
            valueClassName={modelB.adjustments < 0 ? "text-success" : EXPENSE_VALUE}
          />
          <MetricCard
            title="Acquiring"
            value={formatMoney(modelB.acquiring)}
            subtitle={`${shareOfEngineSales(modelB.acquiring)} of sales · Informational`}
            hint="Finance acquiring fee. Included in Marketplace Fees and already reflected before Revenue; shown for information only."
            icon={KPI_ICONS.acquiring}
            {...expenseProps}
          />
          <MetricCard
            title="Estimated Tax"
            value={expenseTaxUnverified && !isEmptyPeriod ? "Tax calculation unverified" : formatMoneyOrPending(modelB.estimatedTax)}
            subtitle={
              modelB.taxCalculationStatus === "OWNER_APPROVED_ESTIMATE" ? `${modelB.taxPercent}% of positive Operating Profit · owner-approved estimate` : expenseTaxUnverified ? "Income/expense evidence or company tax settings require verification" : revenueReady
                ? modelB.taxCalculationStatus === "READY"
                  ? modelB.taxObject === "USN_INCOME_MINUS_EXPENSES"
                    ? `${modelB.taxPercent}% company tax · cumulative period impact`
                    : `${modelB.taxPercent}% of taxable income`
                  : "Tax Engine profile/source unavailable · legacy estimate shown"
                : sanitizeUnavailableReason(undefined, "Awaiting revenue data")
            }
            hint={modelB.taxCalculationStatus === "OWNER_APPROVED_ESTIMATE" ? `Owner-approved management estimate: max(0, Operating Profit) × ${modelB.taxPercent}%. Not a statutory tax return.` : expenseTaxUnverified ? (modelB.taxReadinessReasons?.join(" ") || "Review company tax income, expenses and effective profile in Tax Engine. No verified tax amount is available.") : modelB.taxObject === "USN_INCOME_MINUS_EXPENSES"
              ? `Tax Engine: max(0, income − verified deductible expenses) × ${modelB.taxPercent}%. Cumulative base: ${formatMoney(modelB.taxBase ?? 0)}; recognized expenses in selected period: ${formatMoney(modelB.taxDeductibleExpenses ?? 0)}.`
              : `Tax Engine: taxable income × ${modelB.taxPercent}%. Dashboard income source is persisted Sales API finishedPrice.`}
            icon={KPI_ICONS.tax}
            {...expenseProps}
          />

          <MetricCard
            title="Financing Expense"
            value={formatMoneyOrPending(modelB.financingInterest ?? 0)}
            subtitle="WB loan interest"
            icon={KPI_ICONS.adjustments}
            {...expenseProps}
          />
          <MetricCard
            title="Operating Profit"
            value={formatMoneyOrPending(modelB.operatingProfit)}
            subtitle={
              revenueReady
                ? `${shareOfEngineSales(modelB.operatingProfit)} of sales · before tax`
                : sanitizeUnavailableReason(undefined, "Awaiting revenue data")
            }
            hint="Revenue − Product Cost − Logistics − Storage − Acceptance − Penalties − Adjustments (before tax)."
            icon={KPI_ICONS.profit}
            variant={profitVariant(modelB.operatingProfit, revenueReady, isEmptyPeriod)}
          />
          <MetricCard
            title="Net Profit"
            value={expenseTaxUnverified && !isEmptyPeriod ? "Tax calculation unverified" : formatMoneyOrPending(modelB.finalNetProfit)}
            subtitle={
              expenseTaxUnverified ? "Operating Profit remains available before tax" : revenueReady
                ? `${shareOfEngineSales(modelB.finalNetProfit)} of sales · after tax`
                : sanitizeUnavailableReason(undefined, "Awaiting revenue data")
            }
            hint="Operating Profit − Financing Expense − Estimated Tax."
            icon={KPI_ICONS.profit}
            className="ring-1 ring-primary/30"
            variant={profitVariant(modelB.finalNetProfit, afterTaxReady, isEmptyPeriod)}
          />

          <MetricCard
            title="Return Profit Impact"
            value={expenseTaxUnverified && !isEmptyPeriod ? "Tax calculation unverified" : formatMoneyOrPending(noReturnsScenario.returnProfitImpact)}
            subtitle={
              afterTaxReady
                ? "Potential Profit − Net Profit"
                : sanitizeUnavailableReason(undefined, "Awaiting revenue data")
            }
            hint="Sales-only simulation: add Returned Sales to current Net Profit, holding settlement deductions, costs and tax unchanged. Not a verified return expense or an accounting KPI."
            badge="Simulation"
            icon={KPI_ICONS.returns}
            className={SIMULATION_CARD}
            variant={profitVariant(
              noReturnsScenario.returnProfitImpact,
              afterTaxReady,
              isEmptyPeriod
            )}
          />
          <MetricCard
            title="Potential Profit (No Returns)"
            value={expenseTaxUnverified && !isEmptyPeriod ? "Tax calculation unverified" : formatMoneyOrPending(noReturnsScenario.potentialProfit)}
            subtitle={
              afterTaxReady ? (
                <div className="space-y-0.5">
                  <div>Returned Sales restored; costs and tax unchanged.</div>
                  <div className="tabular-nums text-foreground/80">
                    {isEmptyPeriod
                      ? emptyValue
                      : formatKpiPercent(noReturnsScenario.marginPercentOfGrossSales)}{" "}
                    of Gross Sales
                  </div>
                </div>
              ) : (
                sanitizeUnavailableReason(undefined, "Awaiting revenue data")
              )
            }
            hint="Sales-only simulation: current Net Profit + Returned Sales. Uses the same Finance Revenue basis as actual profit. Settlement deductions, Product Cost, logistics, advertising and tax remain unchanged; this is not a forecast of fully recalculated profit."
            badge="No Returns Scenario"
            icon={KPI_ICONS.profit}
            className={SIMULATION_CARD}
            variant={profitVariant(
              noReturnsScenario.potentialProfit,
              afterTaxReady,
              isEmptyPeriod
            )}
          />
        </div>

        <div className="border-t border-border/60 pt-4">
          <p className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Operational Metrics
          </p>
          <div className="grid auto-rows-fr gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              title="Units Sold"
              value={formatKpiCount(quantities.unitsSold)}
              icon={KPI_ICONS.purchases}
              variant="success"
            />
            <MetricCard
              title="Returned Units"
              value={formatKpiCount(quantities.unitsReturned)}
              subtitle={`Return Rate ${formatRate(kpis.returnRate)}`}
              icon={KPI_ICONS.returns}
              variant={quantities.unitsReturned > 0 ? "warning" : "default"}
              hint="Unit counts for the selected date range. Monetary returns are under Returned Sales."
            />
            <MetricCard
              title="Net Units"
              value={formatKpiCount(quantities.netUnits)}
              icon={KPI_ICONS.units}
              variant="default"
            />
            <MetricCard
              title="Orders"
              value={formatKpiCount(totalOrdersCount)}
              subtitle={
                isEmptyPeriod ? (
                  emptyValue
                ) : (
                  <div className="space-y-0.5">
                    <div>{formatKpiCount(kpis.ordersCount)} non-cancelled</div>
                    <div className="tabular-nums text-foreground/80">
                      {formatMoney(kpis.ordersValue)}
                    </div>
                    <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      Order Amount (seller-discounted)
                    </div>
                  </div>
                )
              }
              icon={KPI_ICONS.orders}
              variant="default"
              hint="Orders Amount is the total monetary value of customer orders (Orders dataset). Order ≠ Sale."
            />
          </div>
        </div>
      </div>
    </KpiSection>
  );
}
