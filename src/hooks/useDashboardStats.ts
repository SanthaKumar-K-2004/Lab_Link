import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { subscribeSync } from "@/lib/realtimeSync";
import {
  subMonths,
  format,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval,
  subDays,
} from "date-fns";

export interface DashboardStats {
  totalItems: number;
  availableItems: number;
  borrowedItems: number;
  maintenanceItems: number;
  damagedItems: number;
  totalUsers: number;
  pendingRequests: number;
  approvedRequests: number;
  rejectedRequests: number;
  totalChemicals: number;
  expiringChemicals: number;
  lowStockItems: number;
  recentActivity: any[];
  topBorrowed: any[];
  categoryDistribution: any[];
  monthlyTrends: any[];
  weeklyUsage: any[];
  itemStatusDistribution: any[];
  maintenanceTrends: any[];
  dailyUsageReports: any[];
  studentActivity: any[];
  isLoading: boolean;
  lastUpdated: Date | null;
  refetch: () => void;
}

const CHART_COLORS = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#f97316",
];

const APPROVED_LIKE_STATUSES = ["approved", "returned", "return_pending"];

export const useDashboardStats = () => {
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [stats, setStats] = useState<DashboardStats>({
    totalItems: 0,
    availableItems: 0,
    borrowedItems: 0,
    maintenanceItems: 0,
    damagedItems: 0,
    totalUsers: 0,
    pendingRequests: 0,
    approvedRequests: 0,
    rejectedRequests: 0,
    totalChemicals: 0,
    expiringChemicals: 0,
    lowStockItems: 0,
    recentActivity: [],
    topBorrowed: [],
    categoryDistribution: [],
    monthlyTrends: [],
    weeklyUsage: [],
    itemStatusDistribution: [],
    maintenanceTrends: [],
    dailyUsageReports: [],
    studentActivity: [],
    isLoading: true,
    lastUpdated: null,
    refetch: () => {},
  });

  const fetchStats = useCallback(async (showLoader = false) => {
    try {
      if (showLoader) {
        setStats((prev) => ({ ...prev, isLoading: true }));
      }

      const sixMonthsAgo = subMonths(new Date(), 6).toISOString();
      const weekStart = startOfWeek(new Date(), { weekStartsOn: 1 });
      const weekEnd = endOfWeek(new Date(), { weekStartsOn: 1 });
      const sevenDaysAgo = subDays(new Date(), 7).toISOString();

      // Execute ALL queries in parallel — zero sequential waterfalls
      const [
        itemsResult,
        usersResult,
        requestsResult,
        chemicalsResult,
        activityResult,
        allRequestsResult,
        weeklyRequestsResult,
        categoriesResult,
        maintenanceResult,
        topItemsResult,
        dailyActivityResult,
        departmentsResult,
        issuedItemsResult,
        returnRequestsResult,
        activeBorrowsResult,
        userDepartmentsResult,
      ] = await Promise.all([
        supabase.from("items").select("id, status, category_id, department_id, name"),
        supabase.from("profiles").select("*", { count: "exact", head: true }),
        supabase.from("borrow_requests").select("status, created_at"),
        supabase
          .from("chemicals")
          .select("expiry_date, current_quantity, minimum_quantity"),
        supabase
          .from("audit_logs")
          .select("action, entity_type, entity_id, created_at, user_id")
          .order("created_at", { ascending: false })
          .limit(5),
        supabase
          .from("borrow_requests")
          .select("created_at, approved_date, status, student_id, item_id, item_department_id")
          .gte("created_at", sixMonthsAgo),
        supabase
          .from("borrow_requests")
          .select("created_at, status")
          .gte("created_at", weekStart.toISOString())
          .lte("created_at", weekEnd.toISOString()),
        supabase.from("categories").select("name, items(count)"),
        supabase
          .from("maintenance_records")
          .select("status, created_at")
          .gte("created_at", sixMonthsAgo),
        supabase
          .from("items")
          .select("name, category:categories(name), issued_items(count)"),
        supabase
          .from("borrow_requests")
          .select("created_at, approved_date, status")
          .or(`created_at.gte.${sevenDaysAgo},approved_date.gte.${sevenDaysAgo}`),
        supabase.from("departments").select("id, name"),
        supabase
          .from("issued_items")
          .select("returned_date, created_at, status")
          .or(
            `created_at.gte.${sevenDaysAgo},returned_date.gte.${sevenDaysAgo}`,
          ),
        supabase
          .from("return_requests")
          .select("created_at, status, return_datetime")
          .gte("created_at", sevenDaysAgo),
        supabase
          .from("issued_items")
          .select("id", { count: "exact", head: true })
          .eq("status", "active")
          .is("returned_date", null),
        supabase.from("user_departments").select("user_id, department_id"),
      ]);

      // Items stats
      const items = itemsResult.data || [];
      const totalItems = items.length;
      const availableItems = items.filter((i) => i.status === "available").length;
      const borrowedItems = activeBorrowsResult.count || 0;
      const maintenanceItems = items.filter(
        (i) => i.status === "under_maintenance",
      ).length;
      const damagedItems = items.filter((i) => i.status === "damaged").length;

      // Map item_id -> department_id for fallback attribution
      const itemDeptMap = new Map<string, string>();
      items.forEach((item: any) => {
        if (item.id && item.department_id) {
          itemDeptMap.set(item.id, item.department_id);
        }
      });

      const totalUsers = usersResult.count || 0;

      // Requests stats
      const requests = requestsResult.data || [];
      const pendingRequests = requests.filter((r) => r.status === "pending").length;
      const approvedRequests = requests.filter((r) => r.status === "approved").length;
      const rejectedRequests = requests.filter((r) => r.status === "rejected").length;

      // Chemicals stats
      const chemicals = chemicalsResult.data || [];
      const totalChemicals = chemicals.length;
      const today = new Date();
      const expiringChemicals = chemicals.filter((c) => {
        if (!c.expiry_date) return false;
        const expiry = new Date(c.expiry_date);
        const diffDays = Math.ceil(
          (expiry.getTime() - today.getTime()) / (1000 * 60 * 60 * 24),
        );
        return diffDays <= 30 && diffDays >= 0;
      }).length;
      const lowStockItems = chemicals.filter(
        (c) => c.current_quantity <= (c.minimum_quantity || 0),
      ).length;

      const recentActivity = activityResult.data || [];

      // Monthly Trends (include 'returned' and 'return_pending' as previously approved)
      const allRequests = allRequestsResult.data || [];
      const monthlyTrends = new Array(6).fill(0).map((_, i) => {
        const date = subMonths(new Date(), 5 - i);
        const monthKey = format(date, "MMM");
        const monthLabel = format(date, "MMM yyyy");
        const monthRequests = allRequests.filter(
          (r) => format(new Date(r.created_at), "MMM yyyy") === monthLabel,
        );
        return {
          name: monthKey,
          requests: monthRequests.length,
          approved: monthRequests.filter((r) =>
            APPROVED_LIKE_STATUSES.includes(r.status),
          ).length,
          rejected: monthRequests.filter((r) => r.status === "rejected").length,
        };
      });

      const issuedItems = issuedItemsResult.data || [];
      const returnRequests = returnRequestsResult.data || [];
      const dailyActivity = dailyActivityResult.data || [];

      // Weekly Usage
      const weekDays = eachDayOfInterval({ start: weekStart, end: weekEnd });
      const weeklyRequests = weeklyRequestsResult.data || [];
      const weeklyUsage = weekDays.map((day) => {
        const dayStr = format(day, "yyyy-MM-dd");
        const dayRequests = weeklyRequests.filter(
          (r) => format(new Date(r.created_at), "yyyy-MM-dd") === dayStr,
        );
        const dayReturns = issuedItems.filter(
          (item) =>
            item.returned_date &&
            format(new Date(item.returned_date), "yyyy-MM-dd") === dayStr,
        ).length;
        return {
          name: format(day, "EEE"),
          value: dayRequests.length,
          borrowed: dayRequests.filter((r) =>
            APPROVED_LIKE_STATUSES.includes(r.status),
          ).length,
          returned: dayReturns,
        };
      });

      // Daily Usage Reports (Last 7 Days)
      const dailyUsageReports = Array.from({ length: 7 }, (_, i) => {
        const date = subDays(new Date(), 6 - i);
        const dateStr = format(date, "yyyy-MM-dd");

        const dayIssuedCheckouts = issuedItems.filter(
          (item) => format(new Date(item.created_at), "yyyy-MM-dd") === dateStr,
        ).length;

        const dayIssuedReturns = issuedItems.filter(
          (item) =>
            item.returned_date &&
            format(new Date(item.returned_date), "yyyy-MM-dd") === dateStr,
        ).length;

        const dayReturnRequests = returnRequests.filter((r) => {
          const returnDate = r.return_datetime
            ? format(new Date(r.return_datetime), "yyyy-MM-dd")
            : format(new Date(r.created_at), "yyyy-MM-dd");
          return (
            returnDate === dateStr &&
            ["accepted", "verified", "approved", "completed"].includes(r.status)
          );
        }).length;

        const dayApprovedRequests = dailyActivity.filter((r) => {
          if (!APPROVED_LIKE_STATUSES.includes(r.status)) return false;
          const refDate = r.approved_date || r.created_at;
          return format(new Date(refDate), "yyyy-MM-dd") === dateStr;
        }).length;

        const totalCheckouts = Math.max(dayIssuedCheckouts, dayApprovedRequests);
        const totalReturns = Math.max(dayIssuedReturns, dayReturnRequests);

        return {
          name: format(date, "dd MMM"),
          shortName: format(date, "EEE"),
          checkouts: totalCheckouts,
          returns: totalReturns,
          requests: dailyActivity.filter(
            (r) => format(new Date(r.created_at), "yyyy-MM-dd") === dateStr,
          ).length,
        };
      });

      // Category Distribution
      const categories = categoriesResult.data || [];
      const categoryDistribution = categories
        .map((c, i) => ({
          name: c.name.length > 12 ? c.name.substring(0, 12) + "..." : c.name,
          fullName: c.name,
          value: c.items?.[0]?.count || 0,
          color: CHART_COLORS[i % CHART_COLORS.length],
        }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 6);

      // Item Status Distribution
      const itemStatusDistribution = [
        { name: "Available", value: availableItems, color: "#22c55e" },
        { name: "Borrowed", value: borrowedItems, color: "#3b82f6" },
        { name: "Maintenance", value: maintenanceItems, color: "#f59e0b" },
        { name: "Damaged", value: damagedItems, color: "#ef4444" },
      ].filter((item) => item.value > 0);

      // Maintenance Trends
      const maintenanceRecords = maintenanceResult.data || [];
      const hasAnyMaintenance = maintenanceRecords.length > 0;
      const maintenanceTrends = new Array(6).fill(0).map((_, i) => {
        const date = subMonths(new Date(), 5 - i);
        const monthKey = format(date, "MMM");
        const monthRecords = maintenanceRecords.filter(
          (r) =>
            format(new Date(r.created_at), "MMM yyyy") ===
            format(date, "MMM yyyy"),
        );
        return {
          name: monthKey,
          total: monthRecords.length,
          completed: monthRecords.filter((r) => r.status === "completed").length,
          pending: monthRecords.filter(
            (r) => r.status === "pending" || r.status === "on_hold",
          ).length,
          inProgress: monthRecords.filter((r) => r.status === "in_progress").length,
          scrapped: monthRecords.filter((r) => r.status === "scrapped").length,
          hasData: hasAnyMaintenance,
        };
      });

      // Student Activity by Department (attribute via item_department_id OR item's department_id OR user_departments)
      const departments = departmentsResult.data || [];
      const userDepartments = userDepartmentsResult.data || [];
      const studentActivity = departments
        .map((dept) => {
          const deptUserIds = new Set(
            userDepartments
              .filter((ud) => ud.department_id === dept.id)
              .map((ud) => ud.user_id),
          );

          const deptRequests = allRequests.filter((r: any) => {
            const reqDeptId = r.item_department_id || itemDeptMap.get(r.item_id);
            if (reqDeptId) return reqDeptId === dept.id;
            return deptUserIds.has(r.student_id);
          });

          const uniqueStudents = new Set(
            deptRequests.map((r: any) => r.student_id),
          ).size;
          const borrowedCount = deptRequests.filter((r: any) =>
            APPROVED_LIKE_STATUSES.includes(r.status),
          ).length;

          return {
            name:
              dept.name.length > 10
                ? dept.name.substring(0, 10) + "..."
                : dept.name,
            fullName: dept.name,
            active: uniqueStudents,
            borrowed: borrowedCount,
            requests: deptRequests.length,
          };
        })
        .filter((d) => d.active > 0 || d.borrowed > 0 || d.requests > 0)
        .sort((a, b) => b.borrowed - a.borrowed || b.requests - a.requests)
        .slice(0, 5);

      // Top Borrowed Items
      const topItemsData = topItemsResult.data || [];
      const topBorrowed = topItemsData
        .map((item) => ({
          name: item.name,
          category: item.category?.name || "Uncategorized",
          count: item.issued_items?.[0]?.count || 0,
        }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);

      setStats({
        totalItems,
        availableItems,
        borrowedItems,
        maintenanceItems,
        damagedItems,
        totalUsers,
        pendingRequests,
        approvedRequests,
        rejectedRequests,
        totalChemicals,
        expiringChemicals,
        lowStockItems,
        recentActivity,
        topBorrowed,
        categoryDistribution,
        monthlyTrends,
        weeklyUsage,
        itemStatusDistribution,
        maintenanceTrends,
        dailyUsageReports,
        studentActivity,
        isLoading: false,
        lastUpdated: new Date(),
        refetch: () => fetchStats(false),
      });
    } catch (error) {
      console.error("Error fetching dashboard stats:", error);
      setStats((prev) => ({
        ...prev,
        isLoading: false,
        lastUpdated: new Date(),
      }));
    }
  }, []);

  useEffect(() => {
    fetchStats(true);

    const scheduleRefresh = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        fetchStats(false);
      }, 250);
    };

    const channel = supabase
      .channel("dashboard-updates")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "items" },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "borrow_requests" },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "maintenance_records" },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "issued_items" },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "return_requests" },
        scheduleRefresh,
      )
      .subscribe();

    const unsubscribeSync = subscribeSync(
      [
        "items",
        "borrow_requests",
        "issued_items",
        "return_requests",
        "maintenance_records",
      ],
      scheduleRefresh,
    );

    const intervalId = setInterval(() => fetchStats(false), 5 * 60 * 1000);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      supabase.removeChannel(channel);
      unsubscribeSync();
      clearInterval(intervalId);
    };
  }, [fetchStats]);

  return { ...stats, refetch: () => fetchStats(false) };
};

export default useDashboardStats;
