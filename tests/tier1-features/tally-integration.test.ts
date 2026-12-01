import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: vi.fn(),
  },
}));

import {
  buildStockItemXml,
  buildLedgerXml,
  buildPurchaseVoucherXml,
  buildStockJournalXml,
  buildDepreciationVoucherXml,
  buildMasterBundleXml,
  parseTallyResponse,
  buildEInvoiceJson,
} from "../../src/services/tallyXmlBuilder";
import {
  resolveTallyUrl,
  calculateDepreciation,
} from "../../src/services/tallyService";

describe("TallyPrime Integration & Kiosk Removal Verification", () => {
  describe("1. SVCURRENTCOMPANY & Header Tag Injection", () => {
    it("injects escaped companyName into <SVCURRENTCOMPANY> across master and voucher XMLs", () => {
      const stockXml = buildStockItemXml({
        name: "Oscilloscope & Probe",
        group: "Lab Equipment",
        unit: "Nos",
        companyName: "LabLink & Co.",
      });
      expect(stockXml).toContain(
        "<SVCURRENTCOMPANY>LabLink &amp; Co.</SVCURRENTCOMPANY>",
      );
      expect(stockXml).not.toContain("<SVCURRENTCOMPANY/>");

      const alterLedgerXml = buildLedgerXml({
        name: "Tektronix India",
        action: "Alter",
        companyName: "LabLink Pvt Ltd",
      });
      expect(alterLedgerXml).toContain('ACTION="Alter"');
      expect(alterLedgerXml).toContain(
        "<SVCURRENTCOMPANY>LabLink Pvt Ltd</SVCURRENTCOMPANY>",
      );

      const poXml = buildPurchaseVoucherXml({
        date: "20261201",
        voucherNumber: "PO-001001",
        supplierLedger: "Tektronix India",
        companyName: "LabLink Pvt Ltd",
        cgstAmount: 90,
        sgstAmount: 90,
        items: [
          {
            stockItemName: "Multimeter",
            quantity: 2,
            rate: 500,
            unit: "Nos",
            amount: 1000,
          },
        ],
      });
      expect(poXml).toContain("<ID>Vouchers</ID>");
      expect(poXml).toContain(
        "<SVCURRENTCOMPANY>LabLink Pvt Ltd</SVCURRENTCOMPANY>",
      );
      expect(poXml).toContain("<AMOUNT>1180.00</AMOUNT>");

      const sjXml = buildStockJournalXml({
        date: "20261201",
        companyName: "LabLink Pvt Ltd",
        sourceItems: [],
        destinationItems: [
          {
            stockItemName: "Sulfuric Acid",
            quantity: 5,
            rate: 100,
            amount: 500,
            unit: "L",
          },
        ],
      });
      expect(sjXml).toContain("<ID>Vouchers</ID>");
      expect(sjXml).toContain(
        "<SVCURRENTCOMPANY>LabLink Pvt Ltd</SVCURRENTCOMPANY>",
      );

      const depXml = buildDepreciationVoucherXml({
        date: "20261201",
        assetName: "3D Printer",
        assetLedger: "Lab Equipment",
        depreciationLedger: "Depreciation A/c",
        amount: 4500,
        companyName: "LabLink Pvt Ltd",
      });
      expect(depXml).toContain("<ID>Vouchers</ID>");
      expect(depXml).toContain(
        "<SVCURRENTCOMPANY>LabLink Pvt Ltd</SVCURRENTCOMPANY>",
      );
    });
  });

  describe("2. Offline Master Bundle XML & Response Parsing", () => {
    it("generates a combined TallyMasters XML envelope for offline import", () => {
      const bundle = buildMasterBundleXml({
        companyName: "Campus Science Lab",
        godowns: [{ name: "Physics Lab" }],
        costCenters: [{ name: "Physics Dept" }],
        ledgers: [{ name: "Sigma Aldrich", parent: "Sundry Creditors" }],
        stockItems: [{ name: "Beaker 500ml", group: "Glassware", unit: "Pcs" }],
      });

      expect(bundle).toContain("<ID>All Masters</ID>");
      expect(bundle).toContain(
        "<SVCURRENTCOMPANY>Campus Science Lab</SVCURRENTCOMPANY>",
      );
      expect(bundle).toContain('<GODOWN NAME="Physics Lab"');
      expect(bundle).toContain('<COSTCENTRE NAME="Physics Dept"');
      expect(bundle).toContain('<LEDGER NAME="Sigma Aldrich"');
      expect(bundle).toContain('<STOCKITEM NAME="Beaker 500ml"');
    });

    it("parses STATUS=1, CREATED, ALTERED, and LINEERROR accurately", () => {
      expect(parseTallyResponse("<RESPONSE><CREATED>1</CREATED></RESPONSE>").success).toBe(true);
      expect(parseTallyResponse("<RESPONSE><STATUS>1</STATUS></RESPONSE>").success).toBe(true);
      const errResp = parseTallyResponse(
        "<RESPONSE><LINEERROR>Ledger already exists</LINEERROR></RESPONSE>",
      );
      expect(errResp.success).toBe(false);
      expect(errResp.errors[0]).toBe("Ledger already exists");
    });
  });

  describe("3. Tally Endpoint URL Resolution & Depreciation Math", () => {
    it("does not append :9000 to https:// tunnel URLs and blocks metadata SSRF hosts", () => {
      expect(
        resolveTallyUrl({
          host: "https://tally-bridge.example.com/",
          port: 9000,
        }),
      ).toBe("https://tally-bridge.example.com");

      expect(resolveTallyUrl({ host: "localhost", port: 9000 })).toBe(
        "http://localhost:9000",
      );

      expect(() =>
        resolveTallyUrl({ host: "169.254.169.254", port: 9000 }),
      ).toThrow(/Prohibited host/i);
    });

    it("computes SLM and WDV depreciation properly", () => {
      const slm = calculateDepreciation({
        itemId: "1",
        itemName: "Spectrometer",
        purchasePrice: 100000,
        purchaseDate: "2026-01-01",
        depreciationRate: 15,
        method: "SLM",
        assetLedger: "Equipment",
        depreciationLedger: "Depreciation",
        periodMonths: 12,
      });
      expect(slm).toBeCloseTo(15000, 2);

      const wdv = calculateDepreciation({
        itemId: "2",
        itemName: "Spectrometer",
        purchasePrice: 100000,
        purchaseDate: "2026-01-01",
        depreciationRate: 20,
        method: "WDV",
        assetLedger: "Equipment",
        depreciationLedger: "Depreciation",
        periodMonths: 6,
      });
      expect(wdv).toBeCloseTo(100000 * (1 - Math.sqrt(0.8)), 2);
    });

    it("populates seller pincode & derives state code in E-Invoice JSON", () => {
      const jsonStr = buildEInvoiceJson({
        sellerGstin: "29ABCDE1234F1Z5",
        sellerName: "Lab Supplies",
        sellerAddress: "MG Road",
        sellerState: "Karnataka",
        sellerStateCode: "",
        sellerPincode: "560001",
        buyerGstin: "29XYZDE9876K1Z2",
        buyerName: "Engineering College",
        buyerAddress: "Campus Rd",
        buyerState: "Karnataka",
        buyerStateCode: "",
        buyerPincode: 560002,
        invoiceNumber: "PO-001005",
        invoiceDate: "01/12/2026",
        invoiceType: "INV",
        items: [],
        totalTaxableValue: 0,
        cgstTotal: 0,
        sgstTotal: 0,
        igstTotal: 0,
        grandTotal: 0,
      });
      const parsed = JSON.parse(jsonStr);
      expect(parsed.SellerDtls.Pin).toBe(560001);
      expect(parsed.SellerDtls.Stcd).toBe("29");
      expect(parsed.BuyerDtls.Pin).toBe(560002);
      expect(parsed.BuyerDtls.Pos).toBe("29");
    });
  });

  describe("4. Source Integrity: Kiosk UI Removed & Purchase Voucher GST Fixed", () => {
    it("ensures KioskMode page, route, and nav shortcuts are completely removed", () => {
      const root = path.resolve(__dirname, "../..");
      expect(fs.existsSync(path.join(root, "src/pages/KioskMode.tsx"))).toBe(
        false,
      );
      const appTsx = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");
      expect(appTsx).not.toContain("/kiosk");
      expect(appTsx).not.toContain("KioskMode");

      const sidebarTsx = fs.readFileSync(
        path.join(root, "src/components/layout/Sidebar.tsx"),
        "utf8",
      );
      expect(sidebarTsx).not.toContain("/kiosk");

      const headerTsx = fs.readFileSync(
        path.join(root, "src/components/layout/Header.tsx"),
        "utf8",
      );
      expect(headerTsx).not.toContain("/kiosk");

      const cmdTsx = fs.readFileSync(
        path.join(root, "src/components/CommandPalette.tsx"),
        "utf8",
      );
      expect(cmdTsx).not.toContain("/kiosk");
    });

    it("ensures createPurchaseVoucher computes taxable subtotal without double-counting GST", () => {
      const root = path.resolve(__dirname, "../..");
      const tallyServiceSrc = fs.readFileSync(
        path.join(root, "src/services/tallyService.ts"),
        "utf8",
      );
      expect(tallyServiceSrc).toContain(
        "const taxableAmount = +(qty * rate * (1 - discountPct / 100)).toFixed(2);",
      );
      expect(tallyServiceSrc).not.toContain("amount: parseFloat(item.total)");
    });
  });
});
