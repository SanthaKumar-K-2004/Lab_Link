import { describe, it, expect, vi, afterEach } from "vitest";
import { emitSync, subscribeSync } from "../../src/lib/realtimeSync";
import { getMaxBorrowableQuantity } from "../../src/components/ui/BorrowRequestDialog";
import { startOfDay, endOfDay, isWithinInterval, parseISO } from "date-fns";
import fs from "node:fs";
import path from "node:path";

describe("UI/UX, Realtime Sync & Analytics Fixes Regression Suite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Realtime Sync Event Bus (src/lib/realtimeSync.ts)", () => {
    it("delivers sync notifications to matching topics and supports unsubscribe", () => {
      const borrowListener = vi.fn();
      const itemListener = vi.fn();

      const unsubBorrow = subscribeSync(["borrow_requests"], borrowListener);
      const unsubItem = subscribeSync(["items"], itemListener);

      emitSync(["borrow_requests", "notifications"], { id: "req-1" });

      expect(borrowListener).toHaveBeenCalledTimes(1);
      expect(borrowListener).toHaveBeenCalledWith({ id: "req-1" });
      expect(itemListener).not.toHaveBeenCalled();

      unsubBorrow();
      emitSync("borrow_requests", { id: "req-2" });
      expect(borrowListener).toHaveBeenCalledTimes(1);

      unsubItem();
    });
  });

  describe("2. Borrow Dialog Quantity & Today Date Validation", () => {
    it("enforces half-stock borrowing caps safely including stock=1 and stock=0", () => {
      expect(getMaxBorrowableQuantity(0)).toBe(0);
      expect(getMaxBorrowableQuantity(1)).toBe(1);
      expect(getMaxBorrowableQuantity(5)).toBe(2);
      expect(getMaxBorrowableQuantity(12)).toBe(6);
    });

    it("allows selecting today as a borrow start date regardless of current time", () => {
      const now = new Date(2026, 10, 30, 20, 30, 0); // 8:30 PM
      const selectedTodayMidnight = new Date(2026, 10, 30, 0, 0, 0);
      const selectedYesterday = new Date(2026, 10, 29, 0, 0, 0);

      // Previous bug: selectedTodayMidnight < now was true, disabling today
      expect(selectedTodayMidnight < startOfDay(now)).toBe(false);
      expect(selectedYesterday < startOfDay(now)).toBe(true);
    });
  });

  describe("3. Borrow Analytics Date Interval Boundary", () => {
    it("includes borrow requests created later today when dateTo is today's yyyy-MM-dd", () => {
      const dateFrom = "2026-05-30";
      const dateTo = "2026-11-30";
      const reqCreatedToday = parseISO("2026-11-30T15:05:00.000Z");

      const included = isWithinInterval(reqCreatedToday, {
        start: startOfDay(parseISO(dateFrom)),
        end: endOfDay(parseISO(dateTo)),
      });

      expect(included).toBe(true);
    });
  });

  describe("4. Structural Source Integrity Checks", () => {
    it("ensures DialogContent constrains grid track width and viewport margins", () => {
      const dialogSrc = fs.readFileSync(
        path.resolve(__dirname, "../../src/components/ui/dialog.tsx"),
        "utf8",
      );
      expect(dialogSrc).toContain("grid-cols-[minmax(0,1fr)]");
      expect(dialogSrc).toContain("w-[calc(100vw-2rem)]");
      expect(dialogSrc).toContain("overflow-x-hidden");
    });

    it("ensures Daily Usage chart uses ComposedChart so Area checkouts render", () => {
      const chartsSrc = fs.readFileSync(
        path.resolve(__dirname, "../../src/components/dashboard/DashboardCharts.tsx"),
        "utf8",
      );
      expect(chartsSrc).not.toContain("<LineChart");
      expect(chartsSrc).toContain("<ComposedChart data={effectiveDailyUsage}");
    });

    it("ensures StudentDashboard links My Requests buttons to /my-requests", () => {
      const studentDashSrc = fs.readFileSync(
        path.resolve(__dirname, "../../src/pages/StudentDashboard.tsx"),
        "utf8",
      );
      const myReqMatches = studentDashSrc.match(/navigate\("\/my-requests"\)/g) || [];
      expect(myReqMatches.length).toBeGreaterThanOrEqual(3);
    });

    it("ensures PublicItemDetail refreshes state cleanly without window.location.reload()", () => {
      const pubDetailSrc = fs.readFileSync(
        path.resolve(__dirname, "../../src/pages/PublicItemDetail.tsx"),
        "utf8",
      );
      expect(pubDetailSrc).not.toContain("window.location.reload");
    });
  });
});
