import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { subscribeSync } from "@/lib/realtimeSync";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  generateBorrowHistoryPDF,
  generateBorrowHistoryExcel,
  BorrowReportRow,
} from "@/lib/reportExports";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { ApprovalMessageDialog } from "@/components/borrow/ApprovalMessageDialog";
import { RejectionDialog } from "@/components/borrow/RejectionDialog";
import { ReturnVerificationDialog } from "@/components/borrow/ReturnVerificationDialog";
import { BorrowStatusBadge } from "@/components/borrow/BorrowStatusBadge";
import {
  ClipboardList,
  Search,
  Check,
  X,
  Calendar,
  User,
  Package,
  RotateCcw,
  Eye,
  Building2,
  Download,
  FileText,
  FileSpreadsheet,
  ChevronDown,
  Loader2,
  MapPin,
  MessageSquare,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";

interface BorrowRequest {
  id: string;
  item_id: string;
  student_id: string;
  requested_start_date: string;
  requested_end_date: string;
  purpose: string | null;
  status: string;
  quantity: number;
  approved_by: string | null;
  approved_date: string | null;
  rejection_reason: string | null;
  pickup_location: string | null;
  collection_datetime: string | null;
  conditions: string | null;
  staff_message: string | null;
  item_department_id: string | null;
  created_at: string;
  updated_at: string | null;
  item?: { name: string; item_code: string; department_id: string };
  student?: { full_name: string; email: string };
}

interface ReturnRequest {
  id: string;
  borrow_request_id: string;
  student_id: string;
  item_id: string;
  quantity: number;
  return_datetime: string;
  item_condition: string;
  condition_notes: string | null;
  return_image_url: string;
  notes: string | null;
  status: string;
  borrow_request?: BorrowRequest;
  item?: { name: string };
  student?: { full_name: string };
}

interface Department {
  id: string;
  name: string;
}

export default function Requests() {
  const { toast } = useToast();
  const { user, userRole } = useAuth();

  const [requests, setRequests] = useState<BorrowRequest[]>([]);
  const [returnRequests, setReturnRequests] = useState<ReturnRequest[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [userDepartments, setUserDepartments] = useState<string[]>([]);

  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState("pending");
  const [departmentFilter, setDepartmentFilter] = useState<string>("all");

  // Dialog states
  const [approvalDialogOpen, setApprovalDialogOpen] = useState(false);
  const [rejectionDialogOpen, setRejectionDialogOpen] = useState(false);
  const [returnVerificationOpen, setReturnVerificationOpen] = useState(false);
  const [detailDialogOpen, setDetailDialogOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<BorrowRequest | null>(null);
  const [selectedReturnRequest, setSelectedReturnRequest] =
    useState<ReturnRequest | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const isAdmin = userRole === "admin";
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchDepartments = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from("departments")
        .select("id, name")
        .eq("is_active", true)
        .order("name");

      if (error) throw error;
      setDepartments(data || []);
    } catch (error) {
      console.error("Failed to fetch departments:", error);
    }
  }, []);

  const fetchUserDepartments = useCallback(async () => {
    if (!user) return;
    try {
      const { data, error } = await supabase
        .from("user_departments")
        .select("department_id")
        .eq("user_id", user.id);

      if (error) throw error;
      setUserDepartments((data || []).map((d) => d.department_id));
    } catch (error) {
      console.error("Failed to fetch user departments:", error);
    }
  }, [user]);

  const fetchAllRequests = useCallback(
    async (showLoader = true) => {
      if (showLoader) setIsLoading(true);
      try {
        let borrowQuery = supabase
          .from("borrow_requests")
          .select(
            `
            *,
            item:items(name, item_code, department_id),
            student:profiles!borrow_requests_student_id_fkey(full_name, email)
          `,
          )
          .order("created_at", { ascending: false });

        if (!isAdmin && userDepartments.length > 0) {
          borrowQuery = borrowQuery.in("item_department_id", userDepartments);
        }

        const returnQuery = supabase
          .from("return_requests")
          .select(
            `
            *,
            item:items(name),
            student:profiles!return_requests_student_id_fkey(full_name)
          `,
          )
          .eq("status", "pending")
          .order("created_at", { ascending: false });

        const [borrowRes, returnRes] = await Promise.all([
          borrowQuery,
          returnQuery,
        ]);

        if (borrowRes.error) throw borrowRes.error;
        setRequests((borrowRes.data || []) as unknown as BorrowRequest[]);
        if (!returnRes.error) {
          setReturnRequests((returnRes.data || []) as unknown as ReturnRequest[]);
        }
      } catch (error: any) {
        if (showLoader) {
          toast({
            variant: "destructive",
            title: "Error",
            description: error.message || "Failed to fetch requests",
          });
        }
      } finally {
        if (showLoader) setIsLoading(false);
      }
    },
    [isAdmin, userDepartments, toast],
  );

  useEffect(() => {
    fetchDepartments();
    fetchUserDepartments();
  }, [fetchDepartments, fetchUserDepartments]);

  useEffect(() => {
    fetchAllRequests(true);

    const scheduleRefresh = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        fetchAllRequests(false);
      }, 200);
    };

    const channel = supabase
      .channel("requests-live-sync")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "borrow_requests" },
        scheduleRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "return_requests" },
        scheduleRefresh,
      )
      .subscribe();

    const unsubscribeSync = subscribeSync(
      ["borrow_requests", "return_requests"],
      scheduleRefresh,
    );

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      supabase.removeChannel(channel);
      unsubscribeSync();
    };
  }, [fetchAllRequests]);

  const openApprovalDialog = (request: BorrowRequest) => {
    setSelectedRequest(request);
    setApprovalDialogOpen(true);
  };

  const openRejectionDialog = (request: BorrowRequest) => {
    setSelectedRequest(request);
    setRejectionDialogOpen(true);
  };

  const openDetailDialog = (request: BorrowRequest) => {
    setSelectedRequest(request);
    setDetailDialogOpen(true);
  };

  const openReturnVerification = (returnReq: ReturnRequest) => {
    setSelectedReturnRequest(returnReq);
    setReturnVerificationOpen(true);
  };

  const handleApprovalSuccess = (patch?: {
    pickup_location: string;
    collection_datetime: string | null;
    conditions: string | null;
    staff_message: string | null;
  }) => {
    if (selectedRequest) {
      const targetId = selectedRequest.id;
      setRequests((prev) =>
        prev.map((r) =>
          r.id === targetId
            ? {
                ...r,
                status: "approved",
                approved_date: new Date().toISOString(),
                ...(patch || {}),
              }
            : r,
        ),
      );
    }
    fetchAllRequests(false);
  };

  const handleRejectionSuccess = (reason?: string) => {
    if (selectedRequest) {
      const targetId = selectedRequest.id;
      setRequests((prev) =>
        prev.map((r) =>
          r.id === targetId
            ? {
                ...r,
                status: "rejected",
                rejection_reason: reason || r.rejection_reason,
              }
            : r,
        ),
      );
    }
    fetchAllRequests(false);
  };

  const handleReturnVerificationSuccess = () => {
    if (selectedReturnRequest) {
      const targetRetId = selectedReturnRequest.id;
      const targetBorrowId = selectedReturnRequest.borrow_request_id;
      setReturnRequests((prev) => prev.filter((r) => r.id !== targetRetId));
      setRequests((prev) =>
        prev.map((r) =>
          r.id === targetBorrowId ? { ...r, status: "returned" } : r,
        ),
      );
    }
    fetchAllRequests(false);
  };

  const getDepartmentName = (deptId: string | null) => {
    if (!deptId) return "—";
    const dept = departments.find((d) => d.id === deptId);
    return dept?.name || "—";
  };

  // Filter requests based on search, status tab, and department
  const filteredRequests = requests.filter((req) => {
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      !q ||
      req.item?.name?.toLowerCase().includes(q) ||
      req.item?.item_code?.toLowerCase().includes(q) ||
      req.student?.full_name?.toLowerCase().includes(q);

    const matchesStatus =
      activeTab === "all" ||
      activeTab === "returns" ||
      req.status === activeTab ||
      (activeTab === "active" &&
        ["approved", "return_pending"].includes(req.status));

    const matchesDepartment =
      departmentFilter === "all" || req.item_department_id === departmentFilter;

    return matchesSearch && matchesStatus && matchesDepartment;
  });

  const filteredReturnRequests = returnRequests.filter((ret) => {
    const q = searchQuery.toLowerCase();
    return (
      !q ||
      ret.item?.name?.toLowerCase().includes(q) ||
      ret.student?.full_name?.toLowerCase().includes(q)
    );
  });

  const handleExport = async (exportType: "pdf" | "excel") => {
    if (filteredRequests.length === 0) {
      toast({
        variant: "destructive",
        title: "No data to export",
        description: "There are no requests matching your filters to export.",
      });
      return;
    }

    setIsExporting(true);
    try {
      const exportData: BorrowReportRow[] = filteredRequests.map((req) => ({
        id: req.id,
        itemName: req.item?.name || "Unknown",
        itemCode: req.item?.item_code || "",
        category: "",
        department: getDepartmentName(req.item_department_id),
        borrowerName: req.student?.full_name || "",
        borrowerEmail: req.student?.email || "",
        quantity: req.quantity || 1,
        purpose: req.purpose || "",
        requestDate: req.created_at,
        startDate: req.requested_start_date,
        endDate: req.requested_end_date,
        status: req.status,
        approvedBy: "",
        approvalDate: req.approved_date || "",
        pickupLocation: req.pickup_location || "",
        returnDate: "",
        receivedBy: "",
        itemCondition: "",
        conditionNotes: "",
      }));

      const filters = {
        departmentId: departmentFilter !== "all" ? departmentFilter : undefined,
        status: activeTab !== "all" ? activeTab : undefined,
      };

      if (exportType === "pdf") {
        generateBorrowHistoryPDF(exportData, filters, "Borrow Requests Report");
      } else {
        generateBorrowHistoryExcel(exportData, filters);
      }

      toast({
        title: "Success",
        description: `Requests exported as ${exportType.toUpperCase()} successfully.`,
      });
    } catch (error) {
      console.error("Export error:", error);
      toast({
        variant: "destructive",
        title: "Export failed",
        description: "Failed to export requests. Please try again.",
      });
    } finally {
      setIsExporting(false);
    }
  };

  // Counts
  const pendingCount = requests.filter((r) => r.status === "pending").length;
  const activeCount = requests.filter((r) =>
    ["approved", "return_pending"].includes(r.status),
  ).length;
  const returnsPendingCount = returnRequests.length;
  const returnedCount = requests.filter((r) => r.status === "returned").length;
  const rejectedCount = requests.filter((r) => r.status === "rejected").length;

  const renderActionButtons = (req: BorrowRequest) => {
    switch (req.status) {
      case "pending":
        return (
          <div className="flex justify-end gap-1.5 sm:gap-2">
            <Button
              size="sm"
              variant="outline"
              className="text-success border-success hover:bg-success/10 h-8 px-2.5"
              onClick={() => openApprovalDialog(req)}
            >
              <Check className="h-4 w-4" />
              <span className="ml-1">Approve</span>
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="text-destructive border-destructive hover:bg-destructive/10 h-8 px-2.5"
              onClick={() => openRejectionDialog(req)}
            >
              <X className="h-4 w-4" />
              <span className="ml-1">Reject</span>
            </Button>
          </div>
        );
      case "return_pending": {
        const matchingReturn = returnRequests.find(
          (ret) => ret.borrow_request_id === req.id,
        );
        return (
          <div className="flex justify-end items-center gap-1.5">
            {matchingReturn && (
              <Button
                size="sm"
                variant="outline"
                className="text-info border-info hover:bg-info/10 h-8 px-2.5"
                onClick={() => openReturnVerification(matchingReturn)}
              >
                <RotateCcw className="h-3.5 w-3.5 mr-1" />
                Verify Return
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-2.5"
              onClick={() => openDetailDialog(req)}
              title="View request details"
            >
              <Eye className="h-4 w-4" />
            </Button>
          </div>
        );
      }
      default:
        return (
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              className="h-8 px-2.5 text-muted-foreground hover:text-foreground"
              onClick={() => openDetailDialog(req)}
              title="View request details"
            >
              <Eye className="h-4 w-4 mr-1" />
              <span className="text-xs">Details</span>
            </Button>
          </div>
        );
    }
  };

  return (
    <DashboardLayout
      title="Borrow Requests"
      subtitle="Manage item borrowing requests"
    >
      <div className="space-y-6">
        {/* Stats - visible on all screen sizes */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-4">
          <Card
            className="cursor-pointer hover:border-primary/40 transition-colors"
            onClick={() => setActiveTab("all")}
          >
            <CardHeader className="p-3 sm:p-4">
              <CardDescription className="text-xs sm:text-sm">Total</CardDescription>
              <CardTitle className="text-xl sm:text-2xl">{requests.length}</CardTitle>
            </CardHeader>
          </Card>
          <Card
            className="border-warning/30 cursor-pointer hover:border-warning transition-colors"
            onClick={() => setActiveTab("pending")}
          >
            <CardHeader className="p-3 sm:p-4">
              <CardDescription className="text-xs sm:text-sm">Pending</CardDescription>
              <CardTitle className="text-xl sm:text-2xl text-warning">
                {pendingCount}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card
            className="border-success/30 cursor-pointer hover:border-success transition-colors"
            onClick={() => setActiveTab("active")}
          >
            <CardHeader className="p-3 sm:p-4">
              <CardDescription className="text-xs sm:text-sm">Active</CardDescription>
              <CardTitle className="text-xl sm:text-2xl text-success">
                {activeCount}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card
            className="border-info/30 cursor-pointer hover:border-info transition-colors"
            onClick={() => setActiveTab("returns")}
          >
            <CardHeader className="p-3 sm:p-4">
              <CardDescription className="text-xs sm:text-sm">Returns</CardDescription>
              <CardTitle className="text-xl sm:text-2xl text-info">
                {returnsPendingCount}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card
            className="cursor-pointer hover:border-primary/40 transition-colors"
            onClick={() => setActiveTab("returned")}
          >
            <CardHeader className="p-3 sm:p-4">
              <CardDescription className="text-xs sm:text-sm">Returned</CardDescription>
              <CardTitle className="text-xl sm:text-2xl">{returnedCount}</CardTitle>
            </CardHeader>
          </Card>
          <Card
            className="border-destructive/30 cursor-pointer hover:border-destructive transition-colors"
            onClick={() => setActiveTab("rejected")}
          >
            <CardHeader className="p-3 sm:p-4">
              <CardDescription className="text-xs sm:text-sm">Rejected</CardDescription>
              <CardTitle className="text-xl sm:text-2xl text-destructive">
                {rejectedCount}
              </CardTitle>
            </CardHeader>
          </Card>
        </div>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search item, code, or student..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-10"
            />
          </div>

          <div className="flex gap-2 w-full sm:w-auto">
            {/* Department Filter */}
            <Select value={departmentFilter} onValueChange={setDepartmentFilter}>
              <SelectTrigger className="flex-1 sm:w-[215px]">
                <Building2 className="h-4 w-4 mr-2 shrink-0 text-muted-foreground" />
                <SelectValue placeholder="All Departments" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Departments</SelectItem>
                {departments.map((dept) => (
                  <SelectItem key={dept.id} value={dept.id}>
                    {dept.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Export Button */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isExporting || filteredRequests.length === 0}
                  className="h-10 shrink-0"
                >
                  {isExporting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  <span className="hidden sm:inline ml-2">Export</span>
                  <ChevronDown className="h-4 w-4 ml-1" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => handleExport("pdf")}>
                  <FileText className="h-4 w-4 mr-2" />
                  Export as PDF
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleExport("excel")}>
                  <FileSpreadsheet className="h-4 w-4 mr-2" />
                  Export as Excel
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="flex flex-wrap h-auto gap-1 p-1 w-full sm:w-fit justify-start">
            <TabsTrigger value="pending" className="text-xs sm:text-sm px-2.5 sm:px-3">
              Pending ({pendingCount})
            </TabsTrigger>
            <TabsTrigger value="active" className="text-xs sm:text-sm px-2.5 sm:px-3">
              Active ({activeCount})
            </TabsTrigger>
            <TabsTrigger
              value="returns"
              className="text-info text-xs sm:text-sm px-2.5 sm:px-3"
            >
              Returns ({returnsPendingCount})
            </TabsTrigger>
            <TabsTrigger value="returned" className="text-xs sm:text-sm px-2.5 sm:px-3">
              Returned ({returnedCount})
            </TabsTrigger>
            <TabsTrigger value="rejected" className="text-xs sm:text-sm px-2.5 sm:px-3">
              Rejected ({rejectedCount})
            </TabsTrigger>
            <TabsTrigger value="all" className="text-xs sm:text-sm px-2.5 sm:px-3">
              All
            </TabsTrigger>
          </TabsList>

          {/* Returns Tab Content */}
          {activeTab === "returns" ? (
            <div className="mt-4">
              <Card>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-lg sm:text-xl">
                    <RotateCcw className="h-5 w-5 text-info" />
                    Pending Return Verifications
                  </CardTitle>
                  <CardDescription>
                    Review and verify item returns from students
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  {filteredReturnRequests.length === 0 ? (
                    <div className="text-center py-12">
                      <RotateCcw className="h-12 w-12 mx-auto text-muted-foreground/30 mb-4" />
                      <p className="text-muted-foreground">No pending returns</p>
                    </div>
                  ) : (
                    <>
                      {/* Mobile Cards */}
                      <div className="space-y-3 md:hidden">
                        {filteredReturnRequests.map((ret) => (
                          <div
                            key={ret.id}
                            className="p-3.5 rounded-xl border bg-card space-y-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-semibold text-sm truncate">
                                  {ret.item?.name || "Unknown"}
                                </p>
                                <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                                  <User className="h-3 w-3" />
                                  {ret.student?.full_name || "Unknown"} · Qty: {ret.quantity}
                                </p>
                              </div>
                              <BorrowStatusBadge status={ret.item_condition} size="sm" />
                            </div>
                            <div className="flex items-center justify-between pt-2 border-t text-xs text-muted-foreground">
                              <span>
                                {formatDistanceToNow(new Date(ret.return_datetime), {
                                  addSuffix: true,
                                })}
                              </span>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openReturnVerification(ret)}
                                className="h-8"
                              >
                                <Eye className="h-4 w-4 mr-1" />
                                Review
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Desktop Table */}
                      <div className="hidden md:block">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Item</TableHead>
                              <TableHead>Student</TableHead>
                              <TableHead>Qty</TableHead>
                              <TableHead>Condition</TableHead>
                              <TableHead>Submitted</TableHead>
                              <TableHead className="text-right">Actions</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredReturnRequests.map((ret) => (
                              <TableRow key={ret.id}>
                                <TableCell>
                                  <p className="font-medium text-sm">
                                    {ret.item?.name || "Unknown"}
                                  </p>
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-2">
                                    <User className="h-4 w-4 text-muted-foreground" />
                                    <span className="text-sm">
                                      {ret.student?.full_name || "Unknown"}
                                    </span>
                                  </div>
                                </TableCell>
                                <TableCell>{ret.quantity}</TableCell>
                                <TableCell>
                                  <BorrowStatusBadge
                                    status={ret.item_condition}
                                    size="sm"
                                  />
                                </TableCell>
                                <TableCell>
                                  <span className="text-xs text-muted-foreground">
                                    {formatDistanceToNow(
                                      new Date(ret.return_datetime),
                                      { addSuffix: true },
                                    )}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => openReturnVerification(ret)}
                                    className="h-8"
                                  >
                                    <Eye className="h-4 w-4 mr-1" />
                                    Review
                                  </Button>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            </div>
          ) : (
            <TabsContent value={activeTab} className="mt-4">
              <Card>
                <CardHeader className="p-4 sm:p-6">
                  <CardTitle className="flex items-center gap-2 text-lg sm:text-xl">
                    <ClipboardList className="h-5 w-5 text-primary" />
                    {activeTab === "all"
                      ? "All Requests"
                      : `${activeTab.charAt(0).toUpperCase() + activeTab.slice(1)} Requests`}
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
                  {isLoading ? (
                    <div className="space-y-3">
                      {[1, 2, 3].map((i) => (
                        <Skeleton key={i} className="h-16 w-full" />
                      ))}
                    </div>
                  ) : filteredRequests.length === 0 ? (
                    <div className="text-center py-12">
                      <ClipboardList className="h-12 w-12 mx-auto text-muted-foreground/30 mb-4" />
                      <p className="text-muted-foreground">No requests found</p>
                    </div>
                  ) : (
                    <>
                      {/* Mobile Cards */}
                      <div className="space-y-3 md:hidden">
                        {filteredRequests.map((req) => (
                          <div
                            key={req.id}
                            className="p-3.5 rounded-xl border bg-card space-y-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-semibold text-sm leading-snug">
                                  {req.item?.name || "Unknown"}
                                </p>
                                <p className="text-xs text-muted-foreground font-mono mt-0.5">
                                  {req.item?.item_code} · Qty: {req.quantity || 1}
                                </p>
                              </div>
                              <BorrowStatusBadge status={req.status} size="sm" />
                            </div>

                            <div className="grid grid-cols-1 gap-1.5 text-xs text-muted-foreground">
                              <div className="flex items-center gap-1.5">
                                <User className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">
                                  {req.student?.full_name || "Unknown"}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Calendar className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                  {format(new Date(req.requested_start_date), "MMM d")} -{" "}
                                  {format(new Date(req.requested_end_date), "MMM d")}
                                </span>
                                <span className="text-muted-foreground/60">·</span>
                                <span>
                                  {formatDistanceToNow(new Date(req.created_at), {
                                    addSuffix: true,
                                  })}
                                </span>
                              </div>
                              {req.pickup_location && (
                                <div className="flex items-center gap-1.5 text-foreground/80">
                                  <MapPin className="h-3.5 w-3.5 text-primary shrink-0" />
                                  <span className="truncate">
                                    Pickup: {req.pickup_location}
                                  </span>
                                </div>
                              )}
                            </div>

                            <div className="pt-2 border-t flex justify-end">
                              {renderActionButtons(req)}
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Desktop Table */}
                      <div className="hidden md:block">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Item</TableHead>
                              <TableHead>Student</TableHead>
                              <TableHead>Duration</TableHead>
                              <TableHead>Status</TableHead>
                              <TableHead>Date</TableHead>
                              <TableHead className="text-right">Actions</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {filteredRequests.map((req) => (
                              <TableRow key={req.id}>
                                <TableCell>
                                  <div>
                                    <p className="font-medium text-sm">
                                      {req.item?.name || "Unknown"}
                                    </p>
                                    <div className="flex items-center gap-2 mt-0.5">
                                      <span className="text-xs text-muted-foreground font-mono">
                                        {req.item?.item_code}
                                      </span>
                                      <Badge
                                        variant="secondary"
                                        className="text-[10px] px-1.5 py-0 h-4"
                                      >
                                        Qty: {req.quantity || 1}
                                      </Badge>
                                      {req.pickup_location && (
                                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                                          <MapPin className="h-3 w-3 text-primary" />
                                          {req.pickup_location}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-2">
                                    <User className="h-4 w-4 text-muted-foreground shrink-0" />
                                    <span className="text-sm">
                                      {req.student?.full_name || "Unknown"}
                                    </span>
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-1 text-sm whitespace-nowrap">
                                    <Calendar className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                    {format(new Date(req.requested_start_date), "MMM d")}{" "}
                                    -{" "}
                                    {format(new Date(req.requested_end_date), "MMM d")}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <BorrowStatusBadge status={req.status} />
                                </TableCell>
                                <TableCell>
                                  <p className="text-xs text-muted-foreground whitespace-nowrap">
                                    {formatDistanceToNow(new Date(req.created_at), {
                                      addSuffix: true,
                                    })}
                                  </p>
                                </TableCell>
                                <TableCell className="text-right">
                                  {renderActionButtons(req)}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          )}
        </Tabs>
      </div>

      {/* Request Detail Dialog */}
      <Dialog open={detailDialogOpen} onOpenChange={setDetailDialogOpen}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-2">
              <ClipboardList className="h-5 w-5 text-primary shrink-0" />
              <span>Request Details</span>
            </DialogTitle>
            <DialogDescription className="break-words">
              {selectedRequest?.item?.name} ({selectedRequest?.item?.item_code})
            </DialogDescription>
          </DialogHeader>

          {selectedRequest && (
            <div className="space-y-3 py-2 text-sm">
              <div className="flex items-center justify-between p-3 rounded-lg bg-muted/50">
                <div>
                  <p className="text-xs text-muted-foreground">Student</p>
                  <p className="font-medium">
                    {selectedRequest.student?.full_name || "Unknown"}
                  </p>
                </div>
                <BorrowStatusBadge status={selectedRequest.status} />
              </div>

              <div className="grid grid-cols-2 gap-3 p-3 rounded-lg border">
                <div>
                  <p className="text-xs text-muted-foreground">Quantity</p>
                  <p className="font-medium">{selectedRequest.quantity || 1}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Borrow Period</p>
                  <p className="font-medium">
                    {format(new Date(selectedRequest.requested_start_date), "MMM d")} –{" "}
                    {format(new Date(selectedRequest.requested_end_date), "MMM d, yyyy")}
                  </p>
                </div>
              </div>

              {selectedRequest.purpose && (
                <div className="p-3 rounded-lg border">
                  <p className="text-xs text-muted-foreground mb-1">Purpose</p>
                  <p>{selectedRequest.purpose}</p>
                </div>
              )}

              {selectedRequest.pickup_location && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-primary/5 border border-primary/20">
                  <MapPin className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  <div>
                    <p className="font-medium text-xs text-muted-foreground">
                      Pickup Location
                    </p>
                    <p className="font-medium">{selectedRequest.pickup_location}</p>
                  </div>
                </div>
              )}

              {selectedRequest.collection_datetime && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-success/5 border border-success/20">
                  <Calendar className="h-4 w-4 text-success mt-0.5 shrink-0" />
                  <div>
                    <p className="font-medium text-xs text-muted-foreground">
                      Collection Scheduled
                    </p>
                    <p className="font-medium">
                      {format(
                        new Date(selectedRequest.collection_datetime),
                        "PPP 'at' p",
                      )}
                    </p>
                  </div>
                </div>
              )}

              {selectedRequest.conditions && (
                <div className="p-3 rounded-lg bg-warning/5 border border-warning/20">
                  <p className="text-xs font-medium text-muted-foreground mb-1">
                    Conditions
                  </p>
                  <p className="whitespace-pre-wrap">{selectedRequest.conditions}</p>
                </div>
              )}

              {selectedRequest.staff_message && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg border">
                  <MessageSquare className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">
                      Staff Instructions
                    </p>
                    <p className="whitespace-pre-wrap">
                      {selectedRequest.staff_message}
                    </p>
                  </div>
                </div>
              )}

              {selectedRequest.rejection_reason && (
                <div className="p-3 rounded-lg bg-destructive/5 border border-destructive/20">
                  <p className="text-xs font-medium text-destructive mb-1">
                    Rejection Reason
                  </p>
                  <p>{selectedRequest.rejection_reason}</p>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDetailDialogOpen(false)}
              className="w-full sm:w-auto"
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Approval Dialog */}
      {selectedRequest && (
        <ApprovalMessageDialog
          isOpen={approvalDialogOpen}
          onClose={() => {
            setApprovalDialogOpen(false);
            setSelectedRequest(null);
          }}
          requestId={selectedRequest.id}
          itemId={selectedRequest.item_id}
          quantity={selectedRequest.quantity || 1}
          requestedEndDate={selectedRequest.requested_end_date}
          itemName={selectedRequest.item?.name || "Unknown Item"}
          studentName={selectedRequest.student?.full_name || "Unknown Student"}
          studentId={selectedRequest.student_id}
          onSuccess={handleApprovalSuccess}
        />
      )}

      {/* Rejection Dialog */}
      {selectedRequest && (
        <RejectionDialog
          isOpen={rejectionDialogOpen}
          onClose={() => {
            setRejectionDialogOpen(false);
            setSelectedRequest(null);
          }}
          requestId={selectedRequest.id}
          itemName={selectedRequest.item?.name || "Unknown Item"}
          studentName={selectedRequest.student?.full_name || "Unknown Student"}
          studentId={selectedRequest.student_id}
          onSuccess={handleRejectionSuccess}
        />
      )}

      {/* Return Verification Dialog */}
      {selectedReturnRequest && (
        <ReturnVerificationDialog
          isOpen={returnVerificationOpen}
          onClose={() => {
            setReturnVerificationOpen(false);
            setSelectedReturnRequest(null);
          }}
          returnRequest={selectedReturnRequest}
          itemName={selectedReturnRequest.item?.name || "Unknown Item"}
          studentName={
            selectedReturnRequest.student?.full_name || "Unknown Student"
          }
          onSuccess={handleReturnVerificationSuccess}
        />
      )}
    </DashboardLayout>
  );
}
