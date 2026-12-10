import { createServerClient, type SupabaseClient } from "@/lib/supabase/server";
import { fetchAllInDateRange, fetchAllRows } from "@/lib/supabase/paginate";
import type {
  ProductCostHistory,
  ProductWithRelations,
  ScopedDateRange,
  WbAd,
  WbFinance,
  WbOrder,
  WbSale,
} from "@/types/database";

async function getClient(client?: SupabaseClient): Promise<SupabaseClient> {
  return client ?? (await createServerClient());
}

/** Read-only persisted data access shared by Dashboard and Reports. */
export async function fetchProductsWithRelations(
  marketplaceAccountId: string,
  client?: SupabaseClient,
  options?: { brandId?: string; columns?: string }
): Promise<ProductWithRelations[]> {
  const supabase = await getClient(client);

  return fetchAllRows<ProductWithRelations>(supabase, "products", {
    marketplaceAccountId,
    selectColumns: options?.columns ?? "*, brand:brands(*), category:categories(*)",
    eqFilters: options?.brandId ? [{ column: "brand_id", value: options.brandId }] : undefined,
    orderBy: { column: "id" },
  });
}

export async function fetchOrdersInRange(
  scope: ScopedDateRange,
  client?: SupabaseClient,
  options?: { productIds?: string[]; columns?: string }
): Promise<WbOrder[]> {
  const supabase = await getClient(client);
  return fetchAllInDateRange<WbOrder>(supabase, "wb_orders", {
    column: "order_date",
    from: scope.from,
    to: scope.to,
    marketplaceAccountId: scope.marketplaceAccountId,
    selectColumns: options?.columns,
    inFilters: options?.productIds
      ? [{ column: "product_id", values: options.productIds }]
      : undefined,
  });
}

export async function fetchSalesInRange(
  scope: ScopedDateRange,
  client?: SupabaseClient,
  options?: { productIds?: string[]; columns?: string; includeHistoricalEvidence?: boolean }
): Promise<WbSale[]> {
  const supabase = await getClient(client);
  const filter = {
    column: "sale_date",
    from: scope.from,
    to: scope.to,
    marketplaceAccountId: scope.marketplaceAccountId,
    selectColumns: options?.columns,
    inFilters: options?.productIds
      ? [{ column: "product_id", values: options.productIds }]
      : undefined,
  };
  if (!options?.includeHistoricalEvidence) {
    return fetchAllInDateRange<WbSale>(supabase, "wb_sales", filter);
  }
  // One DB view, native-first identity reconciliation, no live API fallback.
  try {
    return await fetchAllInDateRange<WbSale>(supabase, "wb_sales_reporting", {
      ...filter,
      selectColumns: options?.columns && !options.columns.includes("*")
        ? `${options.columns}, data_source` : options?.columns,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/Could not find.*wb_sales_reporting|relation .*wb_sales_reporting.*does not exist/i.test(message)) throw error;
    // Additive migration is not deployed yet: retain the existing native path.
    return fetchAllInDateRange<WbSale>(supabase, "wb_sales", filter);
  }
}

function mergeFinanceRowsById(rows: WbFinance[]): WbFinance[] {
  const byId = new Map<string, WbFinance>();
  for (const row of rows) {
    byId.set(String(row.id), row);
  }
  return [...byId.values()];
}

export async function fetchFinanceInRange(
  scope: ScopedDateRange,
  client?: SupabaseClient,
  options?: { productIds?: string[]; columns?: string; excludeZeroAmounts?: boolean; pricingCostCategoriesOnly?: boolean; compactMetadata?: boolean }
): Promise<WbFinance[]> {
  const supabase = await getClient(client);
  if (options?.compactMetadata && options.columns && !options.columns.includes("*")) {
    // Normalized fields already carry the classification and source suffix.
    // Avoid repeating audit descriptions/source keys on every component row.
    // Preserve full legacy evidence only for rows that still require fallback.
    const columns = options.columns.split(",").map(c => c.trim())
      .filter(c => c !== "source_key" && c !== "description").join(",");
    const rows = await fetchFinanceInRange(scope, supabase, { ...options, columns, compactMetadata: false });
    const legacyIds = rows.filter(row => !row.finance_category || !row.wb_source_suffix?.trim() ||
      !row.supplier_oper_name?.trim() || (row.wb_source_suffix === "deduction" &&
        (Number(row.amount) !== 0 || Number(row.raw_amount) !== 0))).map(row => String(row.id));
    const legacy = new Map<string, WbFinance>();
    for (let offset = 0; offset < legacyIds.length; offset += 200) {
      const ids = legacyIds.slice(offset, offset + 200);
      const full = await fetchAllInDateRange<WbFinance>(supabase, "wb_finance", {
        column: "operation_date", from: scope.from, to: scope.to,
        marketplaceAccountId: scope.marketplaceAccountId, selectColumns: options.columns,
        inFilters: [{ column: "id", values: ids }],
      });
      for (const row of full) legacy.set(String(row.id), row);
      if (ids.some(id => !legacy.has(id))) throw new Error("Incomplete legacy Finance evidence while loading");
    }
    return rows.map(row => legacy.get(String(row.id)) ?? row);
  }
  const rangeFilter = {
    column: "operation_date" as const,
    from: scope.from,
    to: scope.to,
    marketplaceAccountId: scope.marketplaceAccountId,
    selectColumns: options?.columns,
    neqFilters: options?.excludeZeroAmounts ? [{column:"amount",value:0}] : undefined,
    orFilters: options?.pricingCostCategoriesOnly ? ["finance_category.in.(LOGISTICS,RETURN_LOGISTICS,STORAGE),finance_category.is.null"] : undefined,
  };

  if (!options?.productIds) {
    return fetchAllInDateRange<WbFinance>(supabase, "wb_finance", rangeFilter);
  }

  if (options.productIds.length === 0) {
    return fetchAllInDateRange<WbFinance>(supabase, "wb_finance", {
      ...rangeFilter,
      isNullFilters: ["product_id"],
    });
  }

  const [productLinked, accountLevel] = await Promise.all([
    fetchAllInDateRange<WbFinance>(supabase, "wb_finance", {
      ...rangeFilter,
      inFilters: [{ column: "product_id", values: options.productIds }],
    }),
    fetchAllInDateRange<WbFinance>(supabase, "wb_finance", {
      ...rangeFilter,
      isNullFilters: ["product_id"],
    }),
  ]);

  return mergeFinanceRowsById([...productLinked, ...accountLevel]);
}

/**
 * Account-wide latest wb_finance.operation_date (read-only data-quality helper).
 * Does not sync or recover Finance from Wildberries.
 */
export async function fetchLatestFinanceOperationDate(
  marketplaceAccountId: string,
  client?: SupabaseClient
): Promise<string | null> {
  const supabase = await getClient(client);
  const { data, error } = await supabase
    .from("wb_finance")
    .select("operation_date")
    .eq("marketplace_account_id", marketplaceAccountId)
    .order("operation_date", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to fetch latest finance operation_date: ${error.message}`);
  }
  if (!data?.operation_date) return null;
  return String(data.operation_date).slice(0, 10);
}

/**
 * True once 20260909090000 has added `marketplace_account_id` to wb_ads.
 *
 * Probed rather than assumed so the read path keeps working on a database where
 * the migration has not been applied yet — the same fallback discipline the
 * finance sync uses for its extended columns.
 */
let wbAdsHasAccountColumn: boolean | null = null;

async function adsSchemaHasAccountColumn(supabase: SupabaseClient): Promise<boolean> {
  if (wbAdsHasAccountColumn !== null) return wbAdsHasAccountColumn;
  const { error } = await supabase.from("wb_ads").select("marketplace_account_id").limit(1);
  wbAdsHasAccountColumn = !error;
  return wbAdsHasAccountColumn;
}

/**
 * Advertising spend for the scoped marketplace account.
 *
 * Two independent isolation layers, because attributing one account's ad spend
 * to another silently corrupts Net Profit:
 *
 *   1. `marketplace_account_id`, once the column exists. This is the real guard.
 *   2. `product_id` restricted to this account's products, which also applies
 *      the brand filter. Orphan ads with a null `product_id` are excluded rather
 *      than guessed by article — article strings are only unique per account, so
 *      matching on them can pull in another account's rows.
 *
 * `supplierArticles` is accepted for call-site compatibility and ignored.
 */
export async function fetchAdsInRange(
  scope: ScopedDateRange,
  client?: SupabaseClient,
  options?: { productIds?: string[]; supplierArticles?: string[]; columns?: string }
): Promise<WbAd[]> {
  const supabase = await getClient(client);
  const selectColumns = options?.columns;
  void options?.supplierArticles;

  let productIds = options?.productIds;
  if (!productIds) {
    const products = await fetchProductsWithRelations(scope.marketplaceAccountId, client, {
      brandId: scope.brandId,
      columns: "id, supplier_article, brand_id",
    });
    productIds = products.map((p) => String(p.id));
  }

  if (productIds.length === 0) return [];

  const accountScoped = await adsSchemaHasAccountColumn(supabase);

  return fetchAllInDateRange<WbAd>(supabase, "wb_ads", {
    column: "campaign_date",
    from: scope.from,
    to: scope.to,
    selectColumns,
    marketplaceAccountId: accountScoped ? scope.marketplaceAccountId : undefined,
    inFilters: [{ column: "product_id", values: productIds }],
  });
}

export async function fetchCostHistory(
  marketplaceAccountId: string,
  client?: SupabaseClient,
  options?: { productIds?: string[]; columns?: string }
): Promise<ProductCostHistory[]> {
  const supabase = await getClient(client);
  const productIds =
    options?.productIds ??
    (
      await fetchProductsWithRelations(marketplaceAccountId, client, {
        columns: "id, supplier_article, brand_id",
      })
    ).map((p) => String(p.id));

  const rows = await fetchAllRows<ProductCostHistory>(supabase, "product_cost_history", {
    selectColumns: options?.columns,
    inFilters: [{ column: "product_id", values: productIds }],
    orderBy: { column: "effective_from", ascending: false },
  });
  return rows;
}
