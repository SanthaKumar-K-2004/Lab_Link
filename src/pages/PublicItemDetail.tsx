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

  /* ---- Precision Spec Tile ---- */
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
      <div className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-3 transition-colors hover:border-border/80">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="flex-shrink-0 w-8 h-8 rounded-lg bg-muted flex items-center justify-center text-muted-foreground">
            <Icon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {label}
            </p>
            <p className="text-sm font-semibold text-foreground mt-0.5 break-words">
              {value}
            </p>
          </div>
        </div>
        {copyable && (
          <button
            type="button"
            onClick={() => handleCopyText(label, copyable)}
            className="text-muted-foreground hover:text-foreground p-1 rounded-md shrink-0"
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
    <div className="min-h-screen bg-slate-50/60 dark:bg-background">
      <Header />

      <div className="max-w-6xl mx-auto px-4 lg:px-6 py-6 sm:py-8">
        {/* Top bar: Breadcrumb + Share */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <nav className="flex items-center gap-2 text-sm text-muted-foreground">
            <Link
              to="/catalog"
              className="hover:text-foreground transition-colors font-medium"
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
            <span className="text-foreground font-semibold truncate max-w-[200px] sm:max-w-xs">
              {item.name}
            </span>
          </nav>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 rounded-lg"
              onClick={() => navigate("/catalog")}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 rounded-lg"
              onClick={handleShareItem}
            >
              <Share2 className="h-3.5 w-3.5" />
              Share
            </Button>
          </div>
        </div>

        {/* Main Content Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10">
          {/* ---- Left: Hardware Stage Image Gallery (5 cols) ---- */}
          <div className="lg:col-span-5 space-y-4">
            <div className="relative group">
              <div
                className="aspect-square w-full rounded-2xl bg-white dark:bg-card overflow-hidden cursor-zoom-in border border-border shadow-sm p-3 sm:p-4 flex items-center justify-center"
                onClick={() => selectedImage && setImageZoomOpen(true)}
              >
                {selectedImage ? (
                  <img
                    src={selectedImage}
                    alt={item.name}
                    className="w-full h-full object-contain rounded-xl transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center text-muted-foreground/30 bg-muted/40 rounded-xl">
                    <FlaskConical className="h-20 w-20 mb-3" />
                    <span className="text-sm font-medium">
                      No Photograph Available
                    </span>
                  </div>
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
                      className="absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg bg-slate-900/75 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-slate-900"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      title="Next image"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleNext();
                      }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/40 backdrop-blur-sm text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/60"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  </>
                )}

                {/* Counter */}
                {allImages.length > 1 && (
                  <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-black/50 backdrop-blur-sm text-white text-xs font-medium">
                    {currentImageIndex + 1} / {allImages.length}
                  </div>
                )}

                {/* Zoom hint */}
                {selectedImage && (
                  <div className="absolute top-3 right-3 px-2 py-1 rounded-lg bg-black/40 backdrop-blur-sm text-white text-xs opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                    <ExternalLink className="h-3 w-3" /> Click to zoom
                  </div>
                )}
              </div>
            </div>

            {/* Thumbnails */}
            {allImages.length > 1 && (
              <div className="flex gap-2 overflow-x-auto pb-2">
                {allImages.map((url, i) => (
                  <button
                    key={i}
                    onClick={() => handleImageSelect(url, i)}
                    className={`flex-shrink-0 w-16 h-16 rounded-lg overflow-hidden border-2 transition-all ${
                      currentImageIndex === i
                        ? "border-primary ring-2 ring-primary/30"
                        : "border-border/50 hover:border-primary/50"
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
          </div>

          {/* ---- Right: Item Details & Actions (7 cols) ---- */}
          <div className="lg:col-span-7 space-y-6">
            {/* Header Block */}
            <div className="rounded-2xl border border-border bg-card p-5 sm:p-6 shadow-sm space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold border ${sc.color}`}
                >
                  <StatusIcon className="h-3.5 w-3.5" />
                  {sc.label}
                </span>
                <Badge
                  variant="outline"
                  className={`capitalize rounded-md ${conditionColors[item.condition] || ""}`}
                >
                  Condition: {item.condition}
                </Badge>
                {item.department?.name && (
                  <Badge variant="secondary" className="rounded-md gap-1">
                    <Building2 className="h-3 w-3" />
                    {item.department.name}
                  </Badge>
                )}
                {item.safety_level && safetyColors[item.safety_level] && (
                  <Badge
                    variant="outline"
                    className={`rounded-md ${safetyColors[item.safety_level]} gap-1`}
                  >
                    <Shield className="h-3 w-3" /> {item.safety_level}
                  </Badge>
                )}
              </div>

              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground leading-tight">
                {item.name}
              </h1>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => handleCopyText("Item Code", item.item_code)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/60 px-2.5 py-1 text-xs font-mono font-semibold text-foreground hover:bg-muted transition-colors"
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
                  <span className="text-xs text-muted-foreground">
                    {item.brand}
                    {item.model_number ? ` · ${item.model_number}` : ""}
                  </span>
                )}
              </div>
            </div>

            {/* Description */}
            {item.description && (
              <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2 mb-2">
                  <Info className="h-3.5 w-3.5 text-primary" /> Instrument Overview
                </h3>
                <p className="text-sm text-foreground/90 leading-relaxed whitespace-pre-line">
                  {item.description}
                </p>
              </div>
            )}

            {/* Availability & Borrowability Readout */}
            <Card className="border-border shadow-sm overflow-hidden rounded-2xl">
              <CardContent className="p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-foreground flex items-center gap-2">
                    <Package className="h-4 w-4 text-primary" /> Stock &amp; Borrow Allocation
                  </h3>
                  <span className="text-xs font-mono text-muted-foreground uppercase">
                    Unit: {item.unit || "pcs"}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      In Stock
                    </p>
                    <p className="font-mono text-2xl font-bold text-foreground mt-0.5">
                      {item.current_quantity}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Max Borrow
                    </p>
                    <p className="font-mono text-2xl font-bold text-primary mt-0.5">
                      {item.is_borrowable ? maxBorrowable : 0}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      Min Reserve
                    </p>
                    <p className="font-mono text-2xl font-bold text-foreground mt-0.5">
                      {item.reorder_threshold ?? item.minimum_quantity ?? 0}
                    </p>
                  </div>
                </div>

                {/* Clean Solid Stock Bar */}
                <div>
                  <div className="h-2 bg-muted rounded-full overflow-hidden">
                    <div
                      ref={progressRef}
                      className="h-full rounded-full transition-all"
                    />
                  </div>
                  {item.is_borrowable && item.current_quantity > 1 && (
                    <p className="text-xs text-muted-foreground mt-2">
                      Students may request up to 50% of available stock ({maxBorrowable} {item.unit || "pcs"}) per request.
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Primary Borrow Action */}
            {item.is_borrowable ? (
              <Button
                size="lg"
                className="w-full gap-2.5 h-12 text-base font-semibold rounded-xl"
                disabled={
                  item.status !== "available" || item.current_quantity <= 0
                }
                onClick={handleBorrowClick}
              >
                {user ? (
                  <>
                    <HandHeart className="h-5 w-5" /> Request to Borrow
                  </>
                ) : (
                  <>
                    <LogIn className="h-5 w-5" /> Sign In to Borrow
                  </>
                )}
              </Button>
            ) : (
              <div className="p-4 rounded-xl bg-muted/60 border border-border text-center">
                <p className="text-sm text-muted-foreground">
                  This item is{" "}
                  <span className="font-semibold text-foreground">
                    restricted to in-lab use
                  </span>{" "}
                  and cannot be borrowed externally.
                </p>
              </div>
            )}

            {/* Technical Specifications Grid */}
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                Technical Specifications &amp; Location
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                <InfoRow icon={MapPin} label="Lab / Cabinet" value={getLocation()} />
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
          <div className="mt-16">
            <h2 className="text-xl font-bold mb-6">Related Items</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
              {relatedItems.map((rel) => (
                <Card
                  key={rel.id}
                  className="group hover:shadow-lg transition-all cursor-pointer border-border/50 hover:border-primary/30 overflow-hidden rounded-xl"
                  onClick={() => navigate(`/catalog/${rel.id}`)}
                >
                  <div className="aspect-square bg-muted relative overflow-hidden">
                    {rel.image_url ? (
                      <img
                        src={rel.image_url}
                        alt={rel.name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <FlaskConical className="h-10 w-10 text-muted-foreground/20" />
                      </div>
                    )}
                    {rel.is_borrowable && (
                      <div className="absolute top-2 left-2">
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500 text-white">
                          <HandHeart className="h-2.5 w-2.5" /> Borrow
                        </span>
                      </div>
                    )}
                  </div>
                  <CardContent className="p-3">
                    <h3 className="font-semibold text-sm truncate group-hover:text-primary transition-colors">
                      {rel.name}
                    </h3>
                    <p className="text-xs text-muted-foreground font-mono">
                      {rel.item_code}
                    </p>
                    <div className="flex items-center justify-between mt-2">
                      <Badge
                        variant="outline"
                        className={`text-[10px] ${conditionColors[rel.condition] || ""}`}
                      >
                        {rel.condition}
                      </Badge>
                      <span className="text-xs font-medium">
                        Qty: {rel.current_quantity}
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
          <div className="flex h-9 w-9 items-center justify-center rounded-lg overflow-hidden bg-white border border-border">
            <img
              src="/lablink-logo.jpg"
              alt="LabLink"
              className="h-full w-full object-cover"
            />
          </div>
          <div className="flex flex-col">
            <span className="font-display text-lg font-bold text-foreground leading-tight">
              LabLink
            </span>
            <span className="text-[9px] text-primary -mt-0.5 tracking-widest font-semibold uppercase">
              CATALOG
            </span>
          </div>
        </Link>

        <div className="flex items-center gap-3">
          <Link to="/catalog">
            <Button variant="ghost" size="sm" className="gap-1.5">
              <Package className="h-4 w-4" /> Catalog
            </Button>
          </Link>
          {user ? (
            <Link to="/dashboard">
              <Button variant="default" size="sm" className="gap-1.5">
                Dashboard
              </Button>
            </Link>
          ) : (
            <Link to="/auth">
              <Button variant="default" size="sm" className="gap-1.5">
                <LogIn className="h-4 w-4" /> Sign In
              </Button>
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
