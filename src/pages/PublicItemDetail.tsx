import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { subscribeSync } from "@/lib/realtimeSync";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { BorrowRequestDialog } from "@/components/ui/BorrowRequestDialog";
import {
  ArrowLeft,
  Package,
  MapPin,
  Calendar,
  Shield,
  Tag,
  Hash,
  Layers,
  HandHeart,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Box,
  Barcode,
  Store,
  Ruler,
  FlaskConical,
  LogIn,
  Sparkles,
  Building2,
  CheckCircle,
  AlertTriangle,
  Clock,
  Eye,
  Info,
  Copy,
  Check,
  Share2,
} from "lucide-react";

/* ---------- types ---------- */
interface ItemData {
  id: string;
  name: string;
  item_code: string;
  serial_number: string | null;
  description: string | null;
  status: string;
  condition: string;
  current_quantity: number;
  reorder_threshold: number | null;
  minimum_quantity?: number | null;
  unit: string | null;
  is_borrowable: boolean;
  image_url: string | null;
  sub_images: string[] | null;
  item_type: string | null;
  safety_level: string | null;
  brand: string | null;
  model_number: string | null;
  storage_location: string | null;
  lab_location: string | null;
  shelf_location: string | null;
  purchase_date: string | null;
  warranty_until: string | null;
  warranty_expiry?: string | null;
  category_id: string | null;
  department_id: string | null;
  category?: { name: string; color_hex: string | null } | null;
  department?: { name: string } | null;
}

interface RelatedItem {
  id: string;
  name: string;
  item_code: string;
  image_url: string | null;
  status: string;
  condition: string;
  current_quantity: number;
  is_borrowable: boolean;
}

/* ---- helpers ---- */
const statusConfig: Record<
  string,
  { color: string; icon: typeof CheckCircle; label: string }
> = {
  available: {
    color: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
    icon: CheckCircle,
    label: "Available",
  },
  borrowed: {
    color: "bg-blue-500/10 text-blue-600 border-blue-500/20",
    icon: Clock,
    label: "Borrowed",
  },
  under_maintenance: {
    color: "bg-amber-500/10 text-amber-600 border-amber-500/20",
    icon: AlertTriangle,
    label: "Under Maintenance",
  },
  damaged: {
    color: "bg-red-500/10 text-red-600 border-red-500/20",
    icon: AlertTriangle,
    label: "Damaged",
  },
};

const conditionColors: Record<string, string> = {
  excellent:
    "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400",
  good: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
  fair: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
  poor: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
};

const safetyColors: Record<string, string> = {
  low: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
  medium:
    "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400",
  high: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
  hazardous: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
};

/* ============================================================= */

export default function PublicItemDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();

  const [item, setItem] = useState<ItemData | null>(null);
  const [relatedItems, setRelatedItems] = useState<RelatedItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [imageZoomOpen, setImageZoomOpen] = useState(false);
  const [borrowDialogOpen, setBorrowDialogOpen] = useState(false);

  // Fetch item
  const fetchItem = useCallback(
    async (showLoader = true) => {
      if (!id) return;
      if (showLoader) setIsLoading(true);
      const { data, error } = await supabase
        .from("items")
        .select(
          `
          *,
          category:categories(name, color_hex),
          department:departments(name)
        `,
        )
        .eq("id", id)
        .single();

      if (!error && data) {
        const itemData = data as unknown as ItemData;
        setItem(itemData);
        setSelectedImage((prev) => prev || itemData.image_url);

        // Fetch related items (same category)
        if (itemData.category_id) {
          const { data: related } = await supabase
            .from("items")
            .select(
              "id, name, item_code, image_url, status, condition, current_quantity, is_borrowable",
            )
            .eq("category_id", itemData.category_id)
            .neq("id", id)
            .neq("status", "archived")
            .limit(8);
          setRelatedItems((related || []) as RelatedItem[]);
        }
      }
      if (showLoader) setIsLoading(false);
    },
    [id],
  );

  useEffect(() => {
    setSelectedImage(null);
    setCurrentImageIndex(0);
    fetchItem(true);

    if (!id) return;
    const channel = supabase
      .channel(`public-item-${id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "items", filter: `id=eq.${id}` },
        () => fetchItem(false),
      )
      .subscribe();

    const unsubscribeSync = subscribeSync(["items", "borrow_requests"], () => {
      fetchItem(false);
    });

    return () => {
      supabase.removeChannel(channel);
      unsubscribeSync();
    };
  }, [id, fetchItem]);

  const allImages = [item?.image_url, ...(item?.sub_images || [])].filter(
    Boolean,
  ) as string[];

  const handleImageSelect = (url: string, idx: number) => {
    setSelectedImage(url);
    setCurrentImageIndex(idx);
  };

  const handlePrev = () => {
    if (allImages.length <= 1) return;
    const newIdx =
      (currentImageIndex - 1 + allImages.length) % allImages.length;
    setSelectedImage(allImages[newIdx]);
    setCurrentImageIndex(newIdx);
  };

  const handleNext = () => {
    if (allImages.length <= 1) return;
    const newIdx = (currentImageIndex + 1) % allImages.length;
    setSelectedImage(allImages[newIdx]);
    setCurrentImageIndex(newIdx);
  };

  const handleBorrowClick = () => {
    if (!user) {
      // Redirect to login with return URL
      toast({
        title: "Login Required",
        description: "Please sign in to borrow this item.",
      });
      navigate(`/auth?redirect=/catalog/${id}`);
      return;
    }
    setBorrowDialogOpen(true);
  };

  const getLocation = () => {
    const parts = [
      item?.lab_location,
      item?.storage_location,
      item?.shelf_location,
    ].filter(Boolean);
    return parts.join(" → ") || null;
  };

  // Loading state
  const progressRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (progressRef.current && item) {
      const minStock = Number(item.reorder_threshold ?? item.minimum_quantity ?? 0);
      const currentQty = Number(item.current_quantity ?? 0);
      const targetMax = Math.max(minStock * 2, currentQty, 1);
      const calculatedWidth = (currentQty / targetMax) * 100;
      const safeWidth = Math.min(Math.max(isNaN(calculatedWidth) ? 0 : calculatedWidth, 0), 100);

      progressRef.current.style.width = `${safeWidth}%`;
      progressRef.current.style.backgroundColor =
        currentQty > minStock ? "#059669" : "#d97706";
    }
  }, [item]);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!imageZoomOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setImageZoomOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [imageZoomOpen]);

  const handleCopyText = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(label);
      setTimeout(() => setCopiedKey(null), 1800);
      toast({ title: `${label} copied`, description: value });
    } catch {
      toast({ title: label, description: value });
    }
  };

  const handleShareItem = async () => {
    const shareUrl = window.location.href;
    try {
      if (navigator.share && item) {
        await navigator.share({ title: item.name, url: shareUrl });
      } else {
        await navigator.clipboard.writeText(shareUrl);
        toast({ title: "Item link copied", description: "Ready to paste or share." });
      }
    } catch {
      // User canceled share sheet
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <Header />
        <div className="max-w-6xl mx-auto px-4 lg:px-6 py-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <Skeleton className="aspect-square rounded-2xl" />
            <div className="space-y-4">
              <Skeleton className="h-10 w-3/4" />
              <Skeleton className="h-6 w-1/3" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Not found
  if (!item) {
    return (
      <div className="min-h-screen bg-background">
        <Header />
        <div className="flex flex-col items-center justify-center py-20 text-center px-4">
          <div className="w-20 h-20 rounded-full bg-muted flex items-center justify-center mb-6">
            <Package className="h-10 w-10 text-muted-foreground" />
          </div>
          <h2 className="text-2xl font-semibold mb-2">Item Not Found</h2>
          <p className="text-muted-foreground mb-8 max-w-md">
            The item you&apos;re looking for doesn&apos;t exist or has been
            removed.
          </p>
          <Button onClick={() => navigate("/catalog")} size="lg">
            <ArrowLeft className="h-4 w-4 mr-2" /> Back to Catalog
          </Button>
        </div>
      </div>
    );
  }

  const sc = statusConfig[item.status] || statusConfig.available;
  const StatusIcon = sc.icon;

  /* ---- Clean Hairline Spec Row ---- */
  const InfoRow = ({
    icon: Icon,
    label,
    value,
    copyable,
  }: {
    icon: React.ElementType;
    label: string;
    value: React.ReactNode;
    copyable?: string;
  }) =>
    value ? (
      <div className="flex items-center justify-between gap-3 py-3 px-4 border-b border-border/50 last:border-b-0 sm:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex-shrink-0 w-7 h-7 rounded-md bg-muted/80 flex items-center justify-center text-muted-foreground">
            <Icon className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-muted-foreground">
              {label}
            </p>
            <p className="text-sm font-medium text-foreground truncate">
              {value}
            </p>
          </div>
        </div>
        {copyable && (
          <button
            type="button"
            onClick={() => handleCopyText(label, copyable)}
            className="text-muted-foreground hover:text-foreground p-1.5 rounded-md hover:bg-muted transition-colors shrink-0"
            title={`Copy ${label}`}
          >
            {copiedKey === label ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    ) : null;

  const maxBorrowable =
    item.current_quantity > 1
      ? Math.max(1, Math.floor(item.current_quantity / 2))
      : item.current_quantity;

  return (
    <div className="min-h-screen bg-background">
      <Header />

      <div className="max-w-6xl mx-auto px-4 lg:px-6 py-6 sm:py-9">
        {/* Top bar: Breadcrumb + Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-7">
          <nav className="flex items-center gap-2 text-xs sm:text-sm text-muted-foreground">
            <Link
              to="/catalog"
              className="hover:text-foreground transition-colors"
            >
              Catalog
            </Link>
            <span>/</span>
            {item.category?.name && (
              <>
                <Link
                  to={`/catalog?cat=${item.category_id}`}
                  className="hover:text-foreground transition-colors"
                >
                  {item.category.name}
                </Link>
                <span>/</span>
              </>
            )}
            <span className="text-foreground font-medium truncate max-w-[200px] sm:max-w-xs">
              {item.name}
            </span>
          </nav>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 rounded-full text-muted-foreground hover:text-foreground"
              onClick={() => navigate("/catalog")}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 rounded-full"
              onClick={handleShareItem}
            >
              <Share2 className="h-3.5 w-3.5" />
              Share
            </Button>
          </div>
        </div>

        {/* Main Asymmetric 2-Column Showcase */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          {/* ---- Left: Sticky Edge-to-Edge Image Stage (5 cols) ---- */}
          <div className="lg:col-span-5 lg:sticky lg:top-24 space-y-3.5">
            <div className="relative group">
              <div
                className="aspect-[4/3] w-full rounded-2xl bg-muted/60 overflow-hidden cursor-zoom-in border border-border/60 shadow-sm"
                onClick={() => selectedImage && setImageZoomOpen(true)}
              >
                {selectedImage ? (
                  <img
                    src={selectedImage}
                    alt={item.name}
                    className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground/30">
                    <FlaskConical className="h-16 w-16 mb-2.5" />
                    <span className="text-xs font-medium">
                      No Photograph Available
                    </span>
                  </div>
                )}

                {/* Subtle bottom gradient when controls present */}
                {selectedImage && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
                )}

                {/* Nav arrows */}
                {allImages.length > 1 && (
                  <>
                    <button
                      title="Previous image"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePrev();
                      }}
                      className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/50 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/70"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      title="Next image"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNext();
                      }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/50 backdrop-blur-md text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/70"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </>
                )}

                {/* Counter */}
                {allImages.length > 1 && (
                  <div className="absolute bottom-3 left-3 px-2.5 py-0.5 rounded-full bg-black/55 backdrop-blur-md text-white text-[11px] font-medium">
                    {currentImageIndex + 1} / {allImages.length}
                  </div>
                )}

                {/* Zoom hint */}
                {selectedImage && (
                  <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md text-white text-[11px] opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                    <ExternalLink className="h-3 w-3" /> Expand
                  </div>
                )}
              </div>
            </div>

            {/* Thumbnails */}
            {allImages.length > 1 && (
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {allImages.map((url, i) => (
                  <button
                    key={i}
                    onClick={() => handleImageSelect(url, i)}
                    className={`flex-shrink-0 w-16 h-16 rounded-xl overflow-hidden border transition-all ${
                      currentImageIndex === i
                        ? "border-primary ring-2 ring-primary/25 opacity-100"
                        : "border-border/60 opacity-70 hover:opacity-100"
                    }`}
                  >
                    <img
                      src={url}
                      alt={`${item.name} - ${i + 1}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}

            {/* Quick Location Strip below image */}
            {getLocation() && (
              <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-muted/40 border border-border/50 text-xs text-muted-foreground">
                <MapPin className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="truncate">{getLocation()}</span>
              </div>
            )}
          </div>

          {/* ---- Right: Editorial Details & Clean Surfaces (7 cols) ---- */}
          <div className="lg:col-span-7 space-y-6">
            {/* Unboxed Clean Header */}
            <div className="space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${sc.color}`}
                >
                  <StatusIcon className="h-3 w-3" />
                  {sc.label}
                </span>
                <Badge
                  variant="outline"
                  className={`capitalize rounded-full font-normal ${conditionColors[item.condition] || ""}`}
                >
                  {item.condition} condition
                </Badge>
                {item.department?.name && (
                  <Badge variant="secondary" className="rounded-full font-normal gap-1">
                    <Building2 className="h-3 w-3" />
                    {item.department.name}
                  </Badge>
                )}
                {item.safety_level && safetyColors[item.safety_level] && (
                  <Badge
                    variant="outline"
                    className={`rounded-full font-normal ${safetyColors[item.safety_level]} gap-1`}
                  >
                    <Shield className="h-3 w-3" /> {item.safety_level}
                  </Badge>
                )}
              </div>

              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-foreground leading-snug">
                {item.name}
              </h1>

              <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
                <button
                  type="button"
                  onClick={() => handleCopyText("Item Code", item.item_code)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/50 px-2.5 py-0.5 font-mono text-foreground hover:bg-muted transition-colors"
                  title="Copy Item Code"
                >
                  <span>{item.item_code}</span>
                  {copiedKey === "Item Code" ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3 text-muted-foreground" />
                  )}
                </button>
                {item.brand && (
                  <span>
                    {item.brand}
                    {item.model_number ? ` · ${item.model_number}` : ""}
                  </span>
                )}
              </div>
            </div>

            {/* Clean Editorial Description */}
            {item.description && (
              <p className="text-sm sm:text-[15px] text-muted-foreground leading-relaxed whitespace-pre-line">
                {item.description}
              </p>
            )}

            {/* Availability & Borrow Bar Surface */}
            <div className="rounded-2xl border border-border/70 bg-card p-5 space-y-4">
              <div className="flex items-baseline justify-between gap-4">
                <div>
                  <p className="text-xs font-medium text-muted-foreground">
                    Live Stock Availability
                  </p>
                  <div className="flex items-baseline gap-2 mt-1">
                    <span className="font-mono text-2xl font-semibold text-foreground">
                      {item.current_quantity}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {item.unit || "pcs"} available
                    </span>
                  </div>
                </div>
                <div className="text-right">
                  {item.is_borrowable ? (
                    <>
                      <p className="text-xs text-muted-foreground">Max per request</p>
                      <p className="font-mono text-sm font-medium text-primary mt-0.5">
                        {maxBorrowable} {item.unit || "pcs"}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-xs text-muted-foreground">Min reserve</p>
                      <p className="font-mono text-sm font-medium text-foreground mt-0.5">
                        {item.reorder_threshold ?? item.minimum_quantity ?? 0}{" "}
                        {item.unit || "pcs"}
                      </p>
                    </>
                  )}
                </div>
              </div>

              <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                <div
                  ref={progressRef}
                  className="h-full rounded-full transition-all"
                />
              </div>

              {item.is_borrowable ? (
                <div className="pt-1 space-y-2">
                  <Button
                    size="lg"
                    className="w-full gap-2 h-11 text-sm font-medium rounded-xl"
                    disabled={
                      item.status !== "available" || item.current_quantity <= 0
                    }
                    onClick={handleBorrowClick}
                  >
                    {user ? (
                      <>
                        <HandHeart className="h-4 w-4" /> Request to Borrow
                      </>
                    ) : (
                      <>
                        <LogIn className="h-4 w-4" /> Sign In to Borrow
                      </>
                    )}
                  </Button>
                  {item.current_quantity > 1 && (
                    <p className="text-[11px] text-center text-muted-foreground">
                      Borrow requests are capped at 50% of current stock ({maxBorrowable}{" "}
                      {item.unit || "pcs"}).
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground pt-1 border-t border-border/50">
                  Restricted to supervised in-lab use only; external borrowing is disabled for this asset.
                </p>
              )}
            </div>

            {/* Unified Specification Sheet */}
            <div className="rounded-2xl border border-border/70 bg-card overflow-hidden">
              <div className="px-4 py-3 border-b border-border/60 bg-muted/25">
                <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Specifications &amp; Custody Details
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 sm:divide-x divide-border/50">
                <InfoRow
                  icon={Tag}
                  label="Category"
                  value={item.category?.name}
                />
                <InfoRow
                  icon={Building2}
                  label="Department"
                  value={item.department?.name}
                />
                <InfoRow
                  icon={Layers}
                  label="Item Type"
                  value={item.item_type}
                />
                <InfoRow icon={Store} label="Manufacturer / Brand" value={item.brand} />
                <InfoRow
                  icon={Barcode}
                  label="Model Number"
                  value={item.model_number}
                  copyable={item.model_number || undefined}
                />
                <InfoRow
                  icon={Hash}
                  label="Serial Number"
                  value={item.serial_number}
                  copyable={item.serial_number || undefined}
                />
                <InfoRow icon={Ruler} label="Unit of Measure" value={item.unit} />
                <InfoRow icon={MapPin} label="Lab / Storage" value={getLocation()} />
                <InfoRow
                  icon={Calendar}
                  label="Purchase Date"
                  value={
                    item.purchase_date
                      ? new Date(item.purchase_date).toLocaleDateString()
                      : null
                  }
                />
                <InfoRow
                  icon={Shield}
                  label="Warranty Expiry"
                  value={
                    item.warranty_until || item.warranty_expiry
                      ? (() => {
                          const dateVal = item.warranty_until || (item.warranty_expiry as string);
                          const parsed = new Date(dateVal);
                          return isNaN(parsed.getTime()) ? null : parsed.toLocaleDateString();
                        })()
                      : null
                  }
                />
              </div>
            </div>
          </div>
        </div>

        {/* ---- Related Items ---- */}
        {relatedItems.length > 0 && (
          <div className="mt-14 pt-10 border-t border-border/60">
            <h2 className="text-lg font-semibold tracking-tight mb-5">Related Instruments</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
              {relatedItems.map((rel) => (
                <Card
                  key={rel.id}
                  className="group hover:shadow-md transition-all cursor-pointer border-border/70 hover:border-primary/40 overflow-hidden rounded-xl"
                  onClick={() => navigate(`/catalog/${rel.id}`)}
                >
                  <div className="aspect-[4/3] bg-muted relative overflow-hidden">
                    {rel.image_url ? (
                      <img
                        src={rel.image_url}
                        alt={rel.name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <FlaskConical className="h-8 w-8 text-muted-foreground/25" />
                      </div>
                    )}
                    {rel.is_borrowable && (
                      <div className="absolute top-2 left-2">
                        <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-medium bg-primary text-primary-foreground shadow-sm">
                          <HandHeart className="h-2.5 w-2.5" /> Borrow
                        </span>
                      </div>
                    )}
                  </div>
                  <CardContent className="p-3">
                    <h3 className="font-medium text-sm truncate group-hover:text-primary transition-colors">
                      {rel.name}
                    </h3>
                    <p className="text-[11px] text-muted-foreground font-mono mt-0.5">
                      {rel.item_code}
                    </p>
                    <div className="flex items-center justify-between mt-2">
                      <Badge
                        variant="outline"
                        className={`text-[10px] font-normal rounded-full ${conditionColors[rel.condition] || ""}`}
                      >
                        {rel.condition}
                      </Badge>
                      <span className="text-xs font-mono text-muted-foreground">
                        Qty {rel.current_quantity}
                      </span>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Image Zoom Modal */}
      {imageZoomOpen && selectedImage && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setImageZoomOpen(false)}
        >
          <img
            src={selectedImage}
            alt={item.name}
            className="max-w-full max-h-full object-contain rounded-lg"
            onClick={(e) => e.stopPropagation()}
          />
          <button
            onClick={() => setImageZoomOpen(false)}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 backdrop-blur-sm text-white flex items-center justify-center hover:bg-white/20 transition-colors"
          >
            ✕
          </button>
        </div>
      )}

      {/* Borrow Dialog (only rendered when user is logged in) */}
      {user && (
        <BorrowRequestDialog
          itemId={id || ""}
          itemName={item.name}
          availableQuantity={item.current_quantity}
          isOpen={borrowDialogOpen}
          onClose={() => setBorrowDialogOpen(false)}
          onSuccess={() => {
            fetchItem(false);
          }}
        />
      )}

      {/* Footer */}
      <footer className="border-t border-border bg-card mt-14">
        <div className="max-w-6xl mx-auto px-4 lg:px-6 py-7">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg overflow-hidden bg-white border border-border">
                <img
                  src="/lablink-logo.jpg"
                  alt="LabLink"
                  className="h-full w-full object-cover"
                />
              </div>
              <span className="font-display text-sm font-bold text-foreground">
                LabLink
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              © 2026 LabLink. A <span className="text-primary font-medium">LabLink Solution</span> by{" "}
              <span className="font-medium text-foreground">Alphax Heros</span>
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}

/* ---- Shared Header Component ---- */
function Header() {
  const { user } = useAuth();
  return (
    <header className="sticky top-0 z-50 border-b border-border bg-background/95 backdrop-blur-sm">
      <div className="max-w-6xl mx-auto flex items-center justify-between h-16 px-4 lg:px-6">
        <Link to="/" className="flex items-center gap-2.5 group">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl overflow-hidden bg-white border border-border/70 shadow-xs">
            <img
              src="/lablink-logo.jpg"
              alt="LabLink"
              className="h-full w-full object-cover"
            />
          </div>
          <div className="flex flex-col leading-none">
            <span className="font-display text-base sm:text-lg font-semibold tracking-tight text-foreground">
              LabLink
            </span>
            <span className="text-[9px] text-primary tracking-[0.18em] font-medium uppercase mt-0.5">
              Catalog
            </span>
          </div>
        </Link>

        <div className="flex items-center gap-2">
          <Link to="/" className="hidden sm:inline-flex">
            <Button variant="ghost" size="sm" className="rounded-full text-muted-foreground hover:text-foreground">
              Home
            </Button>
          </Link>
          <Link to="/catalog">
            <Button variant="ghost" size="sm" className="gap-1.5 rounded-full">
              <Package className="h-3.5 w-3.5" /> Catalog
            </Button>
          </Link>
          {user ? (
            <Link to="/dashboard">
              <Button variant="default" size="sm" className="gap-1.5 rounded-full px-4">
                Dashboard
              </Button>
            </Link>
          ) : (
            <Link to="/auth">
              <Button variant="default" size="sm" className="gap-1.5 rounded-full px-4">
                <LogIn className="h-3.5 w-3.5" /> Sign In
              </Button>
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
