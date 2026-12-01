// ==========================================
// TallyPrime Service
// HTTP client + high-level sync operations
// ==========================================

import { supabase } from "@/integrations/supabase/client";
import {
  buildStockItemXml,
  buildLedgerXml,
  buildGodownXml,
  buildCostCenterXml,
  buildPurchaseVoucherXml,
  buildStockJournalXml,
  buildConnectionTestXml,
  buildBatchStockItemXml,
  buildMasterBundleXml,
  buildLedgerBalanceQueryXml,
  buildDepreciationVoucherXml,
  parseTallyResponse,
  parseLedgerBalanceResponse,
  formatTallyDate,
  type TallyStockItem,
  type TallyLedger,
  type TallyGodown,
  type TallyCostCenter,
  type TallyPurchaseVoucher,
  type TallyStockJournal,
  type TallyResponse,
  type TallyBatchItem,
  type TallyDepreciationEntry,
} from "./tallyXmlBuilder";

// ==========================================
// Types
// ==========================================
export interface TallyConfig {
  id?: string;
  host: string;
  port: number;
  company_name: string;
  is_enabled: boolean;
  last_sync_at?: string;
  use_edge_relay?: boolean;
  buyer_gstin?: string;
  buyer_address?: string;
  buyer_state?: string;
  buyer_pincode?: string;
}

export interface SyncResult {
  success: boolean;
  message: string;
  details?: TallyResponse;
  entityName?: string;
}

// ==========================================
// Resolve & Validate Tally Endpoint URL
// ==========================================
const PROHIBITED_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "metadata.google.internal",
  "0.0.0.0",
  "fd00:ec2::254",
]);

export function resolveTallyUrl(config: Pick<TallyConfig, "host" | "port">): string {
  const raw = (config.host || "localhost").trim().replace(/\/+$/, "");
  const withScheme =
    raw.startsWith("http://") || raw.startsWith("https://")
      ? raw
      : `http://${raw}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid Tally host URL: ${config.host}`);
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    PROHIBITED_HOSTS.has(hostname) ||
    hostname.startsWith("169.254.") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error(
      "Prohibited host: Cloud instance metadata or internal endpoints cannot be targeted.",
    );
  }

  const cleanPath =
    parsed.pathname && parsed.pathname !== "/"
      ? parsed.pathname.replace(/\/+$/, "")
      : "";

  // Preserve explicit port if present in host, or keep clean HTTPS origin (443) without forcing :9000
  if (parsed.port) {
    return `${parsed.protocol}//${parsed.host}${cleanPath}`;
  }
  if (parsed.protocol === "https:") {
    return `${parsed.protocol}//${parsed.hostname}${cleanPath}`;
  }
  const port = config.port || 9000;
  const portSuffix = port === 80 ? "" : `:${port}`;
  return `${parsed.protocol}//${parsed.hostname}${portSuffix}${cleanPath}`;
}

// ==========================================
// Low-level HTTP POST to Tally (with 15s timeout & optional Edge Relay)
// ==========================================
const TALLY_REQUEST_TIMEOUT_MS = 15_000;

async function postToTally(xml: string, config: TallyConfig): Promise<string> {
  const url = resolveTallyUrl(config);
  const isHttps =
    typeof window !== "undefined" && window.location.protocol === "https:";

  if (isHttps && url.startsWith("http://")) {
    throw new Error(
      `Mixed Content Blocked: Cannot connect to HTTP endpoint (${url}) from an HTTPS app. ` +
        `Use an HTTPS tunnel (e.g. Cloudflare Tunnel / ngrok) in Host Settings, or use Download Tally XML.`,
    );
  }

  // When running HTTPS with an HTTPS bridge URL and Edge Relay enabled, route through tally-proxy
  // so X-Tally-Bridge-Token stays server-side and CORS is handled uniformly.
  if (url.startsWith("https://") && config.use_edge_relay !== false) {
    try {
      const { data, error } = await supabase.functions.invoke("tally-proxy", {
        body: {
          action: "relay",
          targetUrl: url,
          xml,
        },
      });
      if (!error && data?.success && typeof data.responseXml === "string") {
        return data.responseXml;
      }
      if (data?.error) {
        throw new Error(data.error);
      }
    } catch (relayErr: any) {
      // Fall back to direct HTTPS fetch only if Edge Function was unreached; propagate upstream relay errors
      if (relayErr?.message && !relayErr.message.includes("Failed to send a request")) {
        throw relayErr;
      }
    }
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/xml",
      },
      body: xml,
      signal: AbortSignal.timeout(TALLY_REQUEST_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(
        `Tally HTTP error: ${response.status} ${response.statusText}`,
      );
    }

    return await response.text();
  } catch (err: any) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new Error(
        `Tally connection timed out after 15s (${url}). Verify TallyPrime is running.`,
      );
    }
    if (isHttps && url.startsWith("http://")) {
      throw new Error(
        `Mixed Content Blocked: Browser cannot connect to insecure Tally endpoint (${url}) from an HTTPS origin. ` +
          `Use an HTTPS tunnel (e.g. Cloudflare Tunnel / ngrok) or Download Tally XML.`,
      );
    }
    if (
      err.name === "TypeError" &&
      (err.message?.includes("Failed to fetch") ||
        err.message?.includes("NetworkError"))
    ) {
      throw new Error(
        `Cannot reach Tally at ${url}. Ensure TallyPrime XML/HTTP server is running, CORS is allowed, or use Download Tally XML.`,
      );
    }
    throw err;
  }
}

async function postMasterWithAutoAlter<
  T extends { action?: "Create" | "Alter"; companyName?: string },
>(
  buildXml: (payload: T) => string,
  payload: T,
  config: TallyConfig,
  preferAlter = false,
): Promise<{ xml: string; responseXml: string; parsed: TallyResponse }> {
  const initialPayload = {
    ...payload,
    companyName: payload.companyName ?? config.company_name,
    action: preferAlter ? ("Alter" as const) : payload.action || ("Create" as const),
  };
  let xml = buildXml(initialPayload);
  let responseXml = await postToTally(xml, config);
  let parsed = parseTallyResponse(responseXml);

  const alreadyExists =
    !parsed.success &&
    parsed.errors.some((e) => e.toLowerCase().includes("already exists"));

  if (alreadyExists && initialPayload.action !== "Alter") {
    xml = buildXml({ ...initialPayload, action: "Alter" });
    responseXml = await postToTally(xml, config);
    parsed = parseTallyResponse(responseXml);
  } else if (
    !parsed.success &&
    initialPayload.action === "Alter" &&
    parsed.errors.some((e) => e.toLowerCase().includes("does not exist"))
  ) {
    xml = buildXml({ ...initialPayload, action: "Create" });
    responseXml = await postToTally(xml, config);
    parsed = parseTallyResponse(responseXml);
  }

  return { xml, responseXml, parsed };
}

// ==========================================
// Log sync operation to database
// ==========================================
async function logSyncOperation(
  operation: string,
  entityType: string,
  entityId: string | null,
  entityName: string,
  requestXml: string,
  response: string,
  status: "success" | "failed" | "pending",
  errorMessage?: string,
) {
  try {
    await supabase.from("tally_sync_logs" as any).insert({
      operation,
      entity_type: entityType,
      entity_id: entityId,
      entity_name: entityName,
      tally_request_xml: requestXml,
      tally_response: response,
      status,
      error_message: errorMessage,
    });
  } catch (err) {
    console.error("Failed to log sync operation:", err);
  }
}

// ==========================================
// Update sync mapping status
// ==========================================
async function upsertSyncMapping(
  entityType: string,
  lablinkId: string,
  lablinkName: string,
  tallyName: string,
  syncStatus: string,
  syncError?: string,
) {
  try {
    // Try to update existing
    const { data: existing } = await supabase
      .from("tally_sync_mappings" as any)
      .select("id")
      .eq("entity_type", entityType)
      .eq("lablink_id", lablinkId)
      .maybeSingle();

    if (existing) {
      await supabase
        .from("tally_sync_mappings" as any)
        .update({
          tally_name: tallyName,
          sync_status: syncStatus,
          last_synced_at: new Date().toISOString(),
          sync_error: syncError || null,
        })
        .eq("id", (existing as any).id);
    } else {
      await supabase.from("tally_sync_mappings" as any).insert({
        entity_type: entityType,
        lablink_id: lablinkId,
        lablink_name: lablinkName,
        tally_name: tallyName,
        sync_status: syncStatus,
        last_synced_at:
          syncStatus === "synced" ? new Date().toISOString() : null,
        sync_error: syncError || null,
      });
    }
  } catch (err) {
    console.error("Failed to upsert sync mapping:", err);
  }
}

// ==========================================
// Configuration Management
// ==========================================
export async function getTallyConfig(): Promise<TallyConfig | null> {
  const { data, error } = await supabase
    .from("tally_config" as any)
    .select("*")
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  return data as any as TallyConfig;
}

export async function saveTallyConfig(
  config: Partial<TallyConfig>,
): Promise<boolean> {
  const existing = await getTallyConfig();
  const basePayload = {
    host: config.host || "localhost",
    port: config.port || 9000,
    company_name: config.company_name || "",
    is_enabled: config.is_enabled ?? false,
  };
  const extendedPayload = {
    ...basePayload,
    use_edge_relay: config.use_edge_relay ?? true,
    buyer_gstin: config.buyer_gstin || "",
    buyer_address: config.buyer_address || "",
    buyer_state: config.buyer_state || "",
    buyer_pincode: config.buyer_pincode || "",
  };

  if (existing?.id) {
    const { error } = await supabase
      .from("tally_config" as any)
      .update(extendedPayload)
      .eq("id", existing.id);
    if (!error) return true;
    // Fallback if extended migration columns are not applied remotely yet
    const { error: baseErr } = await supabase
      .from("tally_config" as any)
      .update(basePayload)
      .eq("id", existing.id);
    return !baseErr;
  } else {
    const { error } = await supabase
      .from("tally_config" as any)
      .insert(extendedPayload);
    if (!error) return true;
    const { error: baseErr } = await supabase
      .from("tally_config" as any)
      .insert(basePayload);
    return !baseErr;
  }
}

// ==========================================
// Connection Test
// ==========================================
export async function testTallyConnection(
  config: TallyConfig,
): Promise<SyncResult> {
  const xml = buildConnectionTestXml();

  try {
    const responseXml = await postToTally(xml, config);
    const parsed = parseTallyResponse(responseXml);

    await logSyncOperation(
      "test_connection",
      "system",
      null,
      "Connection Test",
      xml,
      responseXml,
      parsed.success ? "success" : "failed",
      parsed.errors.join("; "),
    );

    return {
      success: parsed.success,
      message: parsed.success
        ? "Successfully connected to TallyPrime!"
        : `Connection failed: ${parsed.errors.join(", ")}`,
      details: parsed,
    };
  } catch (err: any) {
    const errorMsg = err.message || "Unknown error";

    await logSyncOperation(
      "test_connection",
      "system",
      null,
      "Connection Test",
      xml,
      "",
      "failed",
      errorMsg,
    );

    return {
      success: false,
      message: `Cannot reach TallyPrime: ${errorMsg}. Make sure TallyPrime is running with HTTP server enabled on port ${config.port}.`,
    };
  }
}

// ==========================================
// Sync Stock Items
// ==========================================
export async function syncStockItems(
  config: TallyConfig,
): Promise<SyncResult[]> {
  const results: SyncResult[] = [];

  // Fetch all active items
  const { data: items, error } = await supabase
    .from("items")
    .select("id, name, unit, item_type, item_code")
    .order("name");

  if (error || !items) {
    return [{ success: false, message: "Failed to fetch items from database" }];
  }

  // Fetch all active chemicals
  const { data: chemicals } = await supabase
    .from("chemicals")
    .select("id, name, unit, formula, cas_number")
    .order("name");

  const allItems = [
    ...(items || []).map((i: any) => ({
      id: i.id,
      name: i.name,
      unit: i.unit || "Nos",
      group: i.item_type === "chemical" ? "Chemicals" : "Lab Equipment",
    })),
    ...(chemicals || []).map((c: any) => ({
      id: c.id,
      name: c.name,
      unit: c.unit || "Nos",
      group: "Chemicals",
    })),
  ];

  for (const item of allItems) {
    const tallyItem: TallyStockItem = {
      name: item.name,
      group: item.group,
      unit: item.unit,
      companyName: config.company_name,
    };

    try {
      const { xml, responseXml, parsed } = await postMasterWithAutoAlter(
        buildStockItemXml,
        tallyItem,
        config,
      );

      await logSyncOperation(
        "sync_stock_item",
        "stock_item",
        item.id,
        item.name,
        xml,
        responseXml,
        parsed.success ? "success" : "failed",
        parsed.errors.join("; "),
      );

      await upsertSyncMapping(
        "stock_item",
        item.id,
        item.name,
        item.name,
        parsed.success ? "synced" : "failed",
        parsed.errors.join("; "),
      );

      results.push({
        success: parsed.success,
        message: parsed.success
          ? `Synced: ${item.name}`
          : `Failed: ${item.name} - ${parsed.errors.join(", ")}`,
        entityName: item.name,
        details: parsed,
      });
    } catch (err: any) {
      await logSyncOperation(
        "sync_stock_item",
        "stock_item",
        item.id,
        item.name,
        buildStockItemXml(tallyItem),
        "",
        "failed",
        err.message,
      );
      await upsertSyncMapping(
        "stock_item",
        item.id,
        item.name,
        item.name,
        "failed",
        err.message,
      );
      results.push({
        success: false,
        message: `Error syncing ${item.name}: ${err.message}`,
        entityName: item.name,
      });
    }
  }

  return results;
}

// ==========================================
// Sync Vendor Ledgers
// ==========================================
export async function syncLedgers(config: TallyConfig): Promise<SyncResult[]> {
  const results: SyncResult[] = [];

  const { data: vendors, error } = await supabase
    .from("vendors" as any)
    .select("*")
    .eq("is_active", true)
    .order("name");

  if (error || !vendors) {
    return [
      { success: false, message: "Failed to fetch vendors from database" },
    ];
  }

  for (const vendor of vendors as any[]) {
    const tallyLedger: TallyLedger = {
      name: vendor.tally_ledger_name || vendor.name,
      parent: "Sundry Creditors",
      gstin: vendor.gstin,
      pan: vendor.pan,
      address: vendor.address,
      state: vendor.state,
      pincode: vendor.pincode,
      phone: vendor.phone,
      email: vendor.email,
      creditLimit: vendor.credit_limit,
      companyName: config.company_name,
    };

    try {
      const { xml, responseXml, parsed } = await postMasterWithAutoAlter(
        buildLedgerXml,
        tallyLedger,
        config,
      );

      await logSyncOperation(
        "sync_ledger",
        "ledger",
        vendor.id,
        vendor.name,
        xml,
        responseXml,
        parsed.success ? "success" : "failed",
        parsed.errors.join("; "),
      );

      await upsertSyncMapping(
        "ledger",
        vendor.id,
        vendor.name,
        tallyLedger.name,
        parsed.success ? "synced" : "failed",
        parsed.errors.join("; "),
      );

      results.push({
        success: parsed.success,
        message: parsed.success
          ? `Synced: ${vendor.name}`
          : `Failed: ${vendor.name} - ${parsed.errors.join(", ")}`,
        entityName: vendor.name,
        details: parsed,
      });
    } catch (err: any) {
      await logSyncOperation(
        "sync_ledger",
        "ledger",
        vendor.id,
        vendor.name,
        buildLedgerXml(tallyLedger),
        "",
        "failed",
        err.message,
      );
      await upsertSyncMapping(
        "ledger",
        vendor.id,
        vendor.name,
        tallyLedger.name,
        "failed",
        err.message,
      );
      results.push({
        success: false,
        message: `Error syncing ${vendor.name}: ${err.message}`,
        entityName: vendor.name,
      });
    }
  }

  return results;
}

// ==========================================
// Sync Godowns (Lab Locations)
// ==========================================
export async function syncGodowns(config: TallyConfig): Promise<SyncResult[]> {
  const results: SyncResult[] = [];

  // Get unique locations from items and chemicals
  const [{ data: items }, { data: chemicals }] = await Promise.all([
    supabase.from("items").select("lab_location, storage_location"),
    supabase.from("chemicals").select("storage_location"),
  ]);

  const locations = new Set<string>();
  (items || []).forEach((item: any) => {
    if (item.lab_location) locations.add(item.lab_location);
    if (item.storage_location) locations.add(item.storage_location);
  });
  (chemicals || []).forEach((chem: any) => {
    if (chem.storage_location) locations.add(chem.storage_location);
  });

  for (const location of locations) {
    const godown: TallyGodown = {
      name: location,
      parent: "Main Location",
      companyName: config.company_name,
    };

    try {
      const { xml, responseXml, parsed } = await postMasterWithAutoAlter(
        buildGodownXml,
        godown,
        config,
      );

      await logSyncOperation(
        "sync_godown",
        "godown",
        null,
        location,
        xml,
        responseXml,
        parsed.success ? "success" : "failed",
        parsed.errors.join("; "),
      );

      results.push({
        success: parsed.success,
        message: parsed.success
          ? `Synced: ${location}`
          : `Failed: ${location} - ${parsed.errors.join(", ")}`,
        entityName: location,
        details: parsed,
      });
    } catch (err: any) {
      await logSyncOperation(
        "sync_godown",
        "godown",
        null,
        location,
        buildGodownXml(godown),
        "",
        "failed",
        err.message,
      );
      results.push({
        success: false,
        message: `Error syncing ${location}: ${err.message}`,
        entityName: location,
      });
    }
  }

  return results;
}

// ==========================================
// Sync Cost Centers (Departments)
// ==========================================
export async function syncCostCenters(
  config: TallyConfig,
): Promise<SyncResult[]> {
  const results: SyncResult[] = [];

  const { data: departments, error } = await supabase
    .from("departments")
    .select("id, name")
    .eq("is_active", true)
    .order("name");

  if (error || !departments) {
    return [
      { success: false, message: "Failed to fetch departments from database" },
    ];
  }

  for (const dept of departments) {
    const cc: TallyCostCenter = {
      name: dept.name,
      companyName: config.company_name,
    };

    try {
      const { xml, responseXml, parsed } = await postMasterWithAutoAlter(
        buildCostCenterXml,
        cc,
        config,
      );

      await logSyncOperation(
        "sync_cost_center",
        "cost_center",
        dept.id,
        dept.name,
        xml,
        responseXml,
        parsed.success ? "success" : "failed",
        parsed.errors.join("; "),
      );

      await upsertSyncMapping(
        "cost_center",
        dept.id,
        dept.name,
        dept.name,
        parsed.success ? "synced" : "failed",
        parsed.errors.join("; "),
      );

      results.push({
        success: parsed.success,
        message: parsed.success
          ? `Synced: ${dept.name}`
          : `Failed: ${dept.name} - ${parsed.errors.join(", ")}`,
        entityName: dept.name,
        details: parsed,
      });
    } catch (err: any) {
      await logSyncOperation(
        "sync_cost_center",
        "cost_center",
        dept.id,
        dept.name,
        buildCostCenterXml(cc),
        "",
        "failed",
        err.message,
      );
      await upsertSyncMapping(
        "cost_center",
        dept.id,
        dept.name,
        dept.name,
        "failed",
        err.message,
      );
      results.push({
        success: false,
        message: `Error syncing ${dept.name}: ${err.message}`,
        entityName: dept.name,
      });
    }
  }

  return results;
}

// ==========================================
// Create Purchase Voucher in Tally
// ==========================================
export async function createPurchaseVoucher(
  purchaseOrderId: string,
  config: TallyConfig,
): Promise<SyncResult> {
  // Fetch PO with items and vendor
  const { data: po, error: poError } = await supabase
    .from("purchase_orders" as any)
    .select("*, vendor:vendors(*), department:departments(name)")
    .eq("id", purchaseOrderId)
    .single();

  if (poError || !po) {
    return { success: false, message: "Failed to fetch purchase order" };
  }

  const poData = po as any;

  const { data: poItems, error: itemsError } = await supabase
    .from("purchase_order_items" as any)
    .select("*")
    .eq("purchase_order_id", purchaseOrderId);

  if (itemsError || !poItems) {
    return { success: false, message: "Failed to fetch purchase order items" };
  }

  const voucher: TallyPurchaseVoucher = {
    date: formatTallyDate(poData.order_date),
    voucherNumber: poData.po_number,
    supplierLedger:
      poData.vendor?.tally_ledger_name || poData.vendor?.name || "Unknown",
    narration:
      `Purchase Order ${poData.po_number} - ${poData.notes || ""}`.trim(),
    costCenter: poData.department?.name,
    companyName: config.company_name,
    cgstAmount: parseFloat(poData.cgst_amount) || 0,
    sgstAmount: parseFloat(poData.sgst_amount) || 0,
    igstAmount: parseFloat(poData.igst_amount) || 0,
    items: (poItems as any[]).map((item) => {
      const qty = parseFloat(item.quantity) || 0;
      const rate = parseFloat(item.rate) || 0;
      const discountPct = parseFloat(item.discount_percent) || 0;
      // Compute taxable subtotal (purchase_order_items.total includes GST, so using item.total would double-count GST)
      const taxableAmount = +(qty * rate * (1 - discountPct / 100)).toFixed(2);
      return {
        stockItemName: item.tally_stock_item_name || item.item_name,
        quantity: qty,
        rate,
        unit: item.unit || "Nos",
        amount: taxableAmount,
        batchName: item.batch_number,
        mfgDate: item.manufacture_date
          ? formatTallyDate(item.manufacture_date)
          : undefined,
        expiryDate: item.expiry_date
          ? formatTallyDate(item.expiry_date)
          : undefined,
      };
    }),
  };

  const xml = buildPurchaseVoucherXml(voucher);

  try {
    const responseXml = await postToTally(xml, config);
    const parsed = parseTallyResponse(responseXml);

    await logSyncOperation(
      "create_purchase_voucher",
      "purchase_order",
      purchaseOrderId,
      `PO ${poData.po_number}`,
      xml,
      responseXml,
      parsed.success ? "success" : "failed",
      parsed.errors.join("; "),
    );

    // Update PO sync status
    await supabase
      .from("purchase_orders" as any)
      .update({
        tally_sync_status: parsed.success ? "synced" : "failed",
        tally_sync_error: parsed.success ? null : parsed.errors.join("; "),
        tally_synced_at: parsed.success ? new Date().toISOString() : null,
        status: parsed.success ? "sent_to_tally" : undefined,
      })
      .eq("id", purchaseOrderId);

    return {
      success: parsed.success,
      message: parsed.success
        ? `Purchase voucher created in Tally for ${poData.po_number}`
        : `Failed to create voucher: ${parsed.errors.join(", ")}`,
      details: parsed,
    };
  } catch (err: any) {
    await logSyncOperation(
      "create_purchase_voucher",
      "purchase_order",
      purchaseOrderId,
      `PO ${poData.po_number}`,
      xml,
      "",
      "failed",
      err.message,
    );

    await supabase
      .from("purchase_orders" as any)
      .update({
        tally_sync_status: "failed",
        tally_sync_error: err.message,
      })
      .eq("id", purchaseOrderId);

    return {
      success: false,
      message: `Error creating purchase voucher: ${err.message}`,
    };
  }
}

// ==========================================
// Create Stock Journal (Consumption)
// ==========================================
export async function createStockJournal(
  transactionId: string,
  transactionType: "chemical" | "item",
  config: TallyConfig,
): Promise<SyncResult> {
  let transactionData: any;
  let stockItemName: string;
  let quantity: number;
  let unit: string;
  let location: string | undefined;
  let unitRate = 0;

  if (transactionType === "chemical") {
    const { data, error } = await supabase
      .from("chemical_transactions")
      .select("*, chemical:chemicals(name, unit, storage_location)")
      .eq("id", transactionId)
      .single();

    if (error || !data) {
      return {
        success: false,
        message: "Failed to fetch chemical transaction",
      };
    }
    transactionData = data;
    const chem = (data as any).chemical;
    stockItemName = chem?.name || "Unknown Chemical";
    quantity = Math.abs((data as any).quantity);
    unit = chem?.unit || "Nos";
    location = chem?.storage_location;
  } else {
    const { data, error } = await supabase
      .from("item_transactions")
      .select("*, item:items(name, unit, storage_location, purchase_price)")
      .eq("id", transactionId)
      .single();

    if (error || !data) {
      return { success: false, message: "Failed to fetch item transaction" };
    }
    transactionData = data;
    const item = (data as any).item;
    stockItemName = item?.name || "Unknown Item";
    quantity = Math.abs((data as any).quantity);
    unit = item?.unit || "Nos";
    location = item?.storage_location;
    unitRate = parseFloat(item?.purchase_price) || 0;
  }

  const journal: TallyStockJournal = {
    date: formatTallyDate(transactionData.created_at || new Date()),
    companyName: config.company_name,
    narration:
      `Consumption: ${stockItemName} - ${transactionData.notes || transactionData.purpose || ""}`.trim(),
    sourceItems: [],
    destinationItems: [
      {
        stockItemName,
        quantity,
        rate: unitRate,
        amount: +(quantity * unitRate).toFixed(2),
        godown: location,
        unit,
      },
    ],
  };

  const xml = buildStockJournalXml(journal);

  try {
    const responseXml = await postToTally(xml, config);
    const parsed = parseTallyResponse(responseXml);

    await logSyncOperation(
      "create_stock_journal",
      transactionType,
      transactionId,
      stockItemName,
      xml,
      responseXml,
      parsed.success ? "success" : "failed",
      parsed.errors.join("; "),
    );

    return {
      success: parsed.success,
      message: parsed.success
        ? `Stock journal posted for ${stockItemName}`
        : `Failed: ${parsed.errors.join(", ")}`,
      details: parsed,
    };
  } catch (err: any) {
    await logSyncOperation(
      "create_stock_journal",
      transactionType,
      transactionId,
      stockItemName,
      xml,
      "",
      "failed",
      err.message,
    );
    return {
      success: false,
      message: `Error posting stock journal: ${err.message}`,
    };
  }
}

// ==========================================
// Fetch Sync Stats
// ==========================================
export async function getSyncStats() {
  const [{ data: mappings }, { data: recentLogs }] = await Promise.all([
    supabase.from("tally_sync_mappings" as any).select("entity_type, sync_status"),
    supabase
      .from("tally_sync_logs" as any)
      .select("operation, entity_name, status, created_at")
      .in("operation", ["sync_godown", "sync_batch"])
      .order("created_at", { ascending: false })
      .limit(500),
  ]);

  const stats = {
    stock_items: { total: 0, synced: 0, failed: 0, pending: 0 },
    ledgers: { total: 0, synced: 0, failed: 0, pending: 0 },
    godowns: { total: 0, synced: 0, failed: 0, pending: 0 },
    cost_centers: { total: 0, synced: 0, failed: 0, pending: 0 },
    batch_items: { total: 0, synced: 0, failed: 0, pending: 0 },
  };

  (mappings || []).forEach((m: any) => {
    const key =
      m.entity_type === "stock_item"
        ? "stock_items"
        : m.entity_type === "ledger"
          ? "ledgers"
          : m.entity_type === "godown"
            ? "godowns"
            : "cost_centers";

    stats[key].total++;
    if (m.sync_status === "synced") stats[key].synced++;
    else if (m.sync_status === "failed") stats[key].failed++;
    else stats[key].pending++;
  });

  // Track godowns and batches honestly from latest logs + real inventory totals
  const latestByOp = {
    sync_godown: new Map<string, string>(),
    sync_batch: new Map<string, string>(),
  };

  (recentLogs || []).forEach((log: any) => {
    const map =
      log.operation === "sync_godown"
        ? latestByOp.sync_godown
        : latestByOp.sync_batch;
    const key = log.entity_name || "";
    if (key && !map.has(key)) {
      map.set(key, log.status);
    }
  });

  try {
    const [{ count: batchCount }, { data: items }, { data: chemicals }] =
      await Promise.all([
        supabase
          .from("chemicals")
          .select("*", { count: "exact", head: true })
          .not("batch_number", "is", null),
        supabase.from("items").select("storage_location, lab_location"),
        supabase.from("chemicals").select("storage_location"),
      ]);

    const batchStatuses = Array.from(latestByOp.sync_batch.values());
    const batchSynced = batchStatuses.filter((s) => s === "success").length;
    const batchFailed = batchStatuses.filter((s) => s === "failed").length;
    const totalBatches = Math.max(batchCount || 0, batchStatuses.length);
    stats.batch_items.total = totalBatches;
    stats.batch_items.synced = batchSynced;
    stats.batch_items.failed = batchFailed;
    stats.batch_items.pending = Math.max(0, totalBatches - batchSynced - batchFailed);

    if (stats.godowns.total === 0) {
      const locs = new Set<string>();
      (items || []).forEach((i: any) => {
        if (i.storage_location) locs.add(i.storage_location);
        if (i.lab_location) locs.add(i.lab_location);
      });
      (chemicals || []).forEach((c: any) => {
        if (c.storage_location) locs.add(c.storage_location);
      });
      const godownStatuses = Array.from(latestByOp.sync_godown.values());
      const godownSynced = godownStatuses.filter((s) => s === "success").length;
      const godownFailed = godownStatuses.filter((s) => s === "failed").length;
      const totalGodowns = Math.max(locs.size, godownStatuses.length);
      stats.godowns.total = totalGodowns;
      stats.godowns.synced = godownSynced;
      stats.godowns.failed = godownFailed;
      stats.godowns.pending = Math.max(0, totalGodowns - godownSynced - godownFailed);
    }
  } catch {
    // Non-blocking fallback
  }

  return stats;
}

// ==========================================
// Fetch Sync Logs
// ==========================================
export async function getSyncLogs(limit = 50) {
  const { data, error } = await supabase
    .from("tally_sync_logs" as any)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) return [];
  return data || [];
}

// ==========================================
// Fetch Sync Mappings
// ==========================================
export async function getSyncMappings(entityType?: string) {
  let query = supabase
    .from("tally_sync_mappings" as any)
    .select("*")
    .order("lablink_name");

  if (entityType) {
    query = query.eq("entity_type", entityType);
  }

  const { data, error } = await query;
  if (error) return [];
  return data || [];
}

// ==========================================
// Sync Batch & Expiry Data to Tally
// ==========================================
export async function syncBatchItems(
  config: TallyConfig,
): Promise<SyncResult[]> {
  const results: SyncResult[] = [];

  // Fetch chemicals with batch info
  const { data: chemicals, error } = await supabase
    .from("chemicals")
    .select(
      "id, name, batch_number, manufacture_date, expiry_date, current_quantity, unit, storage_location",
    )
    .not("batch_number", "is", null)
    .order("name");

  if (error || !chemicals) {
    return [
      {
        success: false,
        message: "Failed to fetch chemicals with batch data",
      },
    ];
  }

  for (const chem of chemicals) {
    const batchItem: TallyBatchItem = {
      stockItemName: chem.name,
      batchName: chem.batch_number || "Default",
      quantity: chem.current_quantity || 0,
      rate: 0,
      unit: chem.unit || "Nos",
      godown: chem.storage_location || "Main Location",
      mfgDate: chem.manufacture_date
        ? formatTallyDate(chem.manufacture_date)
        : undefined,
      expiryDate: chem.expiry_date
        ? formatTallyDate(chem.expiry_date)
        : undefined,
      companyName: config.company_name,
    };

    const xml = buildBatchStockItemXml(batchItem);

    try {
      const responseXml = await postToTally(xml, config);
      const parsed = parseTallyResponse(responseXml);

      await logSyncOperation(
        "sync_batch",
        "chemical",
        chem.id,
        `${chem.name} [Batch: ${chem.batch_number}]`,
        xml,
        responseXml,
        parsed.success ? "success" : "failed",
        parsed.errors.join("; "),
      );

      results.push({
        success: parsed.success,
        message: parsed.success
          ? `Synced batch: ${chem.name} (${chem.batch_number})`
          : `Failed: ${chem.name} - ${parsed.errors.join(", ")}`,
        entityName: chem.name,
        details: parsed,
      });
    } catch (err: any) {
      await logSyncOperation(
        "sync_batch",
        "chemical",
        chem.id,
        `${chem.name} [Batch: ${chem.batch_number}]`,
        xml,
        "",
        "failed",
        err.message,
      );
      results.push({
        success: false,
        message: `Error syncing batch for ${chem.name}: ${err.message}`,
        entityName: chem.name,
      });
    }
  }

  return results;
}

export interface BudgetCheckResult {
  success: boolean;
  ledgerName: string;
  balance: number;
  sufficient: boolean;
  message: string;
}

export async function checkBudgetBalance(
  ledgerName: string,
  requiredAmount: number,
  config: TallyConfig,
): Promise<BudgetCheckResult> {
  const xml = buildLedgerBalanceQueryXml(ledgerName, config.company_name);

  try {
    const responseXml = await postToTally(xml, config);
    const balance = parseLedgerBalanceResponse(responseXml);

    if (!balance) {
      return {
        success: false,
        ledgerName,
        balance: 0,
        sufficient: false,
        message: `Could not retrieve balance for ledger "${ledgerName}". Make sure the ledger exists in Tally.`,
      };
    }

    const available = balance.closingBalance;
    const sufficient = available >= requiredAmount;

    return {
      success: true,
      ledgerName: balance.name,
      balance: available,
      sufficient,
      message: sufficient
        ? `Budget OK: ₹${available.toLocaleString("en-IN")} available (need ₹${requiredAmount.toLocaleString("en-IN")})`
        : `⚠️ Insufficient budget: ₹${available.toLocaleString("en-IN")} available, but ₹${requiredAmount.toLocaleString("en-IN")} required (short by ₹${(requiredAmount - available).toLocaleString("en-IN")})`,
    };
  } catch (err: any) {
    return {
      success: false,
      ledgerName,
      balance: 0,
      sufficient: false,
      message: `Error checking budget: ${err.message}`,
    };
  }
}

// ==========================================
// Post Equipment Depreciation to Tally
// ==========================================
export interface DepreciationParams {
  itemId: string;
  itemName: string;
  purchasePrice: number;
  purchaseDate: string;
  depreciationRate: number; // Annual rate %
  method: "SLM" | "WDV"; // Straight Line or Written Down Value
  assetLedger: string;
  depreciationLedger: string;
  costCenter?: string;
  periodMonths?: number; // Default 12
}

export function calculateDepreciation(params: DepreciationParams): number {
  const months = params.periodMonths || 12;
  if (params.method === "SLM") {
    // Straight Line: (Purchase Price × Rate%) / 12 × months
    return (
      ((params.purchasePrice * params.depreciationRate) / 100 / 12) * months
    );
  } else {
    // Written Down Value: Price × (1 - (1-rate%)^(months/12))
    const effectiveRate =
      1 - Math.pow(1 - params.depreciationRate / 100, months / 12);
    return params.purchasePrice * effectiveRate;
  }
}

export async function postDepreciation(
  params: DepreciationParams,
  config: TallyConfig,
): Promise<SyncResult> {
  const amount = +calculateDepreciation(params).toFixed(2);

  if (amount <= 0) {
    return {
      success: false,
      message: "Depreciation amount is zero or negative",
    };
  }

  const entry: TallyDepreciationEntry = {
    date: formatTallyDate(new Date()),
    assetName: params.itemName,
    assetLedger: params.assetLedger,
    depreciationLedger: params.depreciationLedger,
    amount,
    narration: `Depreciation on ${params.itemName} — ${params.method} @ ${params.depreciationRate}% for ${params.periodMonths || 12} months`,
    costCenter: params.costCenter,
    companyName: config.company_name,
  };

  const xml = buildDepreciationVoucherXml(entry);

  try {
    const responseXml = await postToTally(xml, config);
    const parsed = parseTallyResponse(responseXml);

    await logSyncOperation(
      "post_depreciation",
      "item",
      params.itemId,
      params.itemName,
      xml,
      responseXml,
      parsed.success ? "success" : "failed",
      parsed.errors.join("; "),
    );

    return {
      success: parsed.success,
      message: parsed.success
        ? `Depreciation ₹${amount.toLocaleString("en-IN")} posted for ${params.itemName}`
        : `Failed: ${parsed.errors.join(", ")}`,
      details: parsed,
    };
  } catch (err: any) {
    await logSyncOperation(
      "post_depreciation",
      "item",
      params.itemId,
      params.itemName,
      xml,
      "",
      "failed",
      err.message,
    );
    return {
      success: false,
      message: `Error posting depreciation: ${err.message}`,
    };
  }
}

// ==========================================
// Offline Tally XML Bundle Exports
// Allows importing Masters & PO Vouchers into TallyPrime directly
// without HTTP/CORS/Mixed-Content issues
// ==========================================
export async function exportMastersXmlBundle(
  companyName?: string,
): Promise<string> {
  const [
    { data: items },
    { data: chemicals },
    { data: vendors },
    { data: departments },
  ] = await Promise.all([
    supabase
      .from("items")
      .select("name, unit, item_type, lab_location, storage_location")
      .order("name"),
    supabase
      .from("chemicals")
      .select(
        "name, unit, storage_location, batch_number, manufacture_date, expiry_date, current_quantity",
      )
      .order("name"),
    supabase
      .from("vendors" as any)
      .select("*")
      .eq("is_active", true)
      .order("name"),
    supabase
      .from("departments")
      .select("name")
      .eq("is_active", true)
      .order("name"),
  ]);

  const locationSet = new Set<string>();
  (items || []).forEach((i: any) => {
    if (i.lab_location) locationSet.add(i.lab_location);
    if (i.storage_location) locationSet.add(i.storage_location);
  });
  (chemicals || []).forEach((c: any) => {
    if (c.storage_location) locationSet.add(c.storage_location);
  });

  const stockItems: TallyStockItem[] = [
    ...(items || []).map((i: any) => ({
      name: i.name,
      group: i.item_type === "chemical" ? "Chemicals" : "Lab Equipment",
      unit: i.unit || "Nos",
    })),
    ...(chemicals || []).map((c: any) => ({
      name: c.name,
      group: "Chemicals",
      unit: c.unit || "Nos",
    })),
  ];

  const ledgers: TallyLedger[] = ((vendors as any[]) || []).map((v: any) => ({
    name: v.tally_ledger_name || v.name,
    parent: "Sundry Creditors",
    gstin: v.gstin,
    pan: v.pan,
    address: v.address,
    state: v.state,
    pincode: v.pincode,
    phone: v.phone,
    email: v.email,
    creditLimit: v.credit_limit,
  }));

  const godowns: TallyGodown[] = Array.from(locationSet).map((loc) => ({
    name: loc,
    parent: "Main Location",
  }));

  const costCenters: TallyCostCenter[] = (departments || []).map((d: any) => ({
    name: d.name,
  }));

  const batchItems: TallyBatchItem[] = (chemicals || [])
    .filter((c: any) => Boolean(c.batch_number))
    .map((c: any) => ({
      stockItemName: c.name,
      batchName: c.batch_number,
      quantity: c.current_quantity || 0,
      rate: 0,
      unit: c.unit || "Nos",
      godown: c.storage_location || "Main Location",
      mfgDate: c.manufacture_date
        ? formatTallyDate(c.manufacture_date)
        : undefined,
      expiryDate: c.expiry_date ? formatTallyDate(c.expiry_date) : undefined,
    }));

  return buildMasterBundleXml({
    companyName,
    stockItems,
    ledgers,
    godowns,
    costCenters,
    batchItems,
  });
}

export async function exportPurchaseVoucherXml(
  purchaseOrderId: string,
  companyName?: string,
): Promise<{ xml: string; poNumber: string } | null> {
  const { data: po, error: poError } = await supabase
    .from("purchase_orders" as any)
    .select("*, vendor:vendors(*), department:departments(name)")
    .eq("id", purchaseOrderId)
    .single();

  if (poError || !po) return null;
  const poData = po as any;

  const { data: poItems, error: itemsError } = await supabase
    .from("purchase_order_items" as any)
    .select("*")
    .eq("purchase_order_id", purchaseOrderId);

  if (itemsError || !poItems) return null;

  const xml = buildPurchaseVoucherXml({
    date: formatTallyDate(poData.order_date),
    voucherNumber: poData.po_number,
    supplierLedger:
      poData.vendor?.tally_ledger_name || poData.vendor?.name || "Unknown",
    narration:
      `Purchase Order ${poData.po_number} - ${poData.notes || ""}`.trim(),
    costCenter: poData.department?.name,
    companyName,
    cgstAmount: parseFloat(poData.cgst_amount) || 0,
    sgstAmount: parseFloat(poData.sgst_amount) || 0,
    igstAmount: parseFloat(poData.igst_amount) || 0,
    items: (poItems as any[]).map((item) => {
      const qty = parseFloat(item.quantity) || 0;
      const rate = parseFloat(item.rate) || 0;
      const discountPct = parseFloat(item.discount_percent) || 0;
      return {
        stockItemName: item.tally_stock_item_name || item.item_name,
        quantity: qty,
        rate,
        unit: item.unit || "Nos",
        amount: +(qty * rate * (1 - discountPct / 100)).toFixed(2),
        batchName: item.batch_number,
        mfgDate: item.manufacture_date
          ? formatTallyDate(item.manufacture_date)
          : undefined,
        expiryDate: item.expiry_date
          ? formatTallyDate(item.expiry_date)
          : undefined,
      };
    }),
  });

  return { xml, poNumber: poData.po_number };
}

export async function submitEInvoiceToIrp(
  eInvoiceJsonString: string,
): Promise<{ success: boolean; data?: unknown; message: string }> {
  try {
    const eInvoicePayload = JSON.parse(eInvoiceJsonString);
    const { data, error } = await supabase.functions.invoke("tally-proxy", {
      body: {
        action: "generate_einvoice",
        eInvoicePayload,
      },
    });
    if (error) {
      return {
        success: false,
        message: error.message || "Failed to reach GST IRP relay",
      };
    }
    if (!data?.success) {
      return {
        success: false,
        message: data?.error || "IRP rejected or credentials unconfigured",
      };
    }
    return {
      success: true,
      data: data.data,
      message: "E-Invoice submitted to IRP successfully",
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || "Invalid E-Invoice JSON payload",
    };
  }
}
