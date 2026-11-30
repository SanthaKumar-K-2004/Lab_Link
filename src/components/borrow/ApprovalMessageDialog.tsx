import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { emitSync } from "@/lib/realtimeSync";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  CalendarIcon,
  Loader2,
  CheckCircle,
  MapPin,
  FileText,
  MessageSquare,
  Clock,
} from "lucide-react";
import { format, startOfDay } from "date-fns";
import { cn } from "@/lib/utils";

interface ApprovalMessageDialogProps {
  isOpen: boolean;
  onClose: () => void;
  requestId: string;
  itemId?: string;
  quantity?: number;
  requestedEndDate?: string;
  itemName: string;
  studentName: string;
  studentId: string;
  onSuccess?: (patch?: {
    pickup_location: string;
    collection_datetime: string | null;
    conditions: string | null;
    staff_message: string | null;
  }) => void;
}

export function ApprovalMessageDialog({
  isOpen,
  onClose,
  requestId,
  itemId: propItemId,
  quantity: propQuantity,
  requestedEndDate: propEndDate,
  itemName,
  studentName,
  studentId,
  onSuccess,
}: ApprovalMessageDialogProps) {
  const { user } = useAuth();
  const { toast } = useToast();

  const [collectionDate, setCollectionDate] = useState<Date | undefined>(new Date());
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const [collectionTime, setCollectionTime] = useState("10:00");
  const [pickupLocation, setPickupLocation] = useState("");
  const [conditions, setConditions] = useState("");
  const [additionalInstructions, setAdditionalInstructions] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const todayStart = startOfDay(new Date());

  const handleApprove = async () => {
    if (!user) {
      toast({
        variant: "destructive",
        title: "Authentication Error",
        description: "You must be logged in to approve requests.",
      });
      return;
    }

    if (!pickupLocation.trim()) {
      toast({
        variant: "destructive",
        title: "Missing Information",
        description: "Please enter a pickup location.",
      });
      return;
    }

    setIsSubmitting(true);

    try {
      const collectionDateTime = collectionDate
        ? new Date(`${format(collectionDate, "yyyy-MM-dd")}T${collectionTime}:00`)
        : null;
      const collectionIso = collectionDateTime?.toISOString() || null;
      const trimmedLocation = pickupLocation.trim();
      const trimmedConditions = conditions.trim() || null;
      const trimmedInstructions = additionalInstructions.trim() || null;

      // Step 1: Update borrow request and retrieve request/item details in parallel
      const updatePromise = supabase
        .from("borrow_requests")
        .update({
          status: "approved",
          approved_by: user.id,
          approved_date: new Date().toISOString(),
          collection_datetime: collectionIso,
          pickup_location: trimmedLocation,
          conditions: trimmedConditions,
          staff_message: trimmedInstructions,
        })
        .eq("id", requestId);

      const reqDetailsPromise =
        propItemId && propQuantity
          ? Promise.resolve({
              data: {
                item_id: propItemId,
                quantity: propQuantity,
                requested_end_date: propEndDate || null,
                student_id: studentId,
              },
              error: null,
            })
          : supabase
              .from("borrow_requests")
              .select("item_id, quantity, requested_end_date, student_id")
              .eq("id", requestId)
              .single();

      const itemPromise = propItemId
        ? supabase
            .from("items")
            .select("current_quantity, status")
            .eq("id", propItemId)
            .single()
        : Promise.resolve({ data: null, error: null });

      const [{ error: updateError }, reqResult, prefetchedItem] = await Promise.all([
        updatePromise,
        reqDetailsPromise,
        itemPromise,
      ]);

      if (updateError) throw updateError;

      const requestData = reqResult.data;
      let itemData = prefetchedItem.data;

      if (requestData && !itemData) {
        const { data: fetchedItem } = await supabase
          .from("items")
          .select("current_quantity, status")
          .eq("id", requestData.item_id)
          .single();
        itemData = fetchedItem;
      }

      const messageContent =
        `Your request to borrow ${itemName} has been approved!\n\n` +
        `📅 Collection: ${collectionDateTime ? format(collectionDateTime, "PPP 'at' p") : "TBD"}\n` +
        `📍 Pickup Location: ${trimmedLocation}\n` +
        (trimmedConditions ? `📋 Conditions: ${trimmedConditions}\n` : "") +
        (trimmedInstructions ? `💬 Instructions: ${trimmedInstructions}` : "");

      // Step 2: Update stock, issue record, and create borrow message in parallel
      const followUpOps: PromiseLike<unknown>[] = [
        supabase.from("borrow_messages").insert({
          borrow_request_id: requestId,
          sender_id: user.id,
          recipient_id: studentId,
          message_type: "approval",
          subject: `Borrow Request Approved: ${itemName}`,
          message: messageContent,
          collection_datetime: collectionIso,
          pickup_location: trimmedLocation,
          conditions: trimmedConditions,
          additional_instructions: trimmedInstructions,
        }),
      ];

      if (requestData) {
        const borrowQty = requestData.quantity || 1;

        if (itemData) {
          const newQuantity = Math.max(0, (itemData.current_quantity || 0) - borrowQty);
          const newStatus = newQuantity <= 0 ? "borrowed" : itemData.status;

          followUpOps.push(
            supabase
              .from("items")
              .update({
                current_quantity: newQuantity,
                status: newStatus,
              })
              .eq("id", requestData.item_id),
          );
        }

        const targetStudentId = studentId || requestData.student_id;
        const dueDate =
          requestData.requested_end_date ||
          new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

        followUpOps.push(
          supabase.from("issued_items").insert({
            borrow_request_id: requestId,
            item_id: requestData.item_id,
            issued_to: targetStudentId,
            issued_by: user.id,
            due_date: dueDate,
            quantity_issued: borrowQty,
            status: "active",
            condition_at_issue: trimmedConditions || "Good",
          }),
        );
      }

      await Promise.allSettled(followUpOps);

      toast({
        title: "Request Approved!",
        description: `${studentName}'s request has been approved. They will be notified immediately.`,
      });

      emitSync(["borrow_requests", "items", "issued_items", "notifications"]);

      // Reset form
      setPickupLocation("");
      setConditions("");
      setAdditionalInstructions("");
      setCollectionDate(new Date());
      setCollectionTime("10:00");

      onSuccess?.({
        pickup_location: trimmedLocation,
        collection_datetime: collectionIso,
        conditions: trimmedConditions,
        staff_message: trimmedInstructions,
      });
      onClose();
    } catch (error: any) {
      console.error("Error approving request:", error);
      toast({
        variant: "destructive",
        title: "Approval Failed",
        description: error.message || "Failed to approve request. Please try again.",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle className="h-5 w-5 text-success shrink-0" />
            <span>Approve Borrow Request</span>
          </DialogTitle>
          <DialogDescription className="break-words">
            Approve <strong>{studentName}</strong>&apos;s request to borrow{" "}
            <strong>{itemName}</strong>. Add collection details and any conditions.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2 min-w-0">
          {/* Collection Date & Time */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-2 min-w-0">
              <Label className="flex items-center gap-2">
                <CalendarIcon className="h-4 w-4 shrink-0" />
                Collection Date
              </Label>
              <Popover open={datePopoverOpen} onOpenChange={setDatePopoverOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className={cn(
                      "w-full justify-start text-left font-normal min-w-0",
                      !collectionDate && "text-muted-foreground",
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
                    <span className="truncate">
                      {collectionDate ? format(collectionDate, "PPP") : "Select date"}
                    </span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={collectionDate}
                    onSelect={(d) => {
                      setCollectionDate(d);
                      setDatePopoverOpen(false);
                    }}
                    disabled={(date) => date < todayStart}
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-2 min-w-0">
              <Label htmlFor="time" className="flex items-center gap-2">
                <Clock className="h-4 w-4 shrink-0" />
                Collection Time
              </Label>
              <Input
                id="time"
                type="time"
                value={collectionTime}
                onChange={(e) => setCollectionTime(e.target.value)}
                className="w-full"
              />
            </div>
          </div>

          {/* Pickup Location */}
          <div className="space-y-2 min-w-0">
            <Label htmlFor="location" className="flex items-center gap-2">
              <MapPin className="h-4 w-4 shrink-0" />
              Pickup Location *
            </Label>
            <Input
              id="location"
              placeholder="e.g., Lab A, Room 101, Ground Floor"
              value={pickupLocation}
              onChange={(e) => setPickupLocation(e.target.value)}
            />
          </div>

          {/* Conditions / Rules */}
          <div className="space-y-2 min-w-0">
            <Label htmlFor="conditions" className="flex items-center gap-2">
              <FileText className="h-4 w-4 shrink-0" />
              Conditions / Rules (Optional)
            </Label>
            <Textarea
              id="conditions"
              placeholder="e.g., Handle with care, Return by 5 PM, Required safety gear..."
              value={conditions}
              onChange={(e) => setConditions(e.target.value)}
              className="min-h-[60px] resize-none"
            />
          </div>

          {/* Additional Instructions */}
          <div className="space-y-2 min-w-0">
            <Label htmlFor="instructions" className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 shrink-0" />
              Additional Instructions (Optional)
            </Label>
            <Textarea
              id="instructions"
              placeholder="Any other information for the student..."
              value={additionalInstructions}
              onChange={(e) => setAdditionalInstructions(e.target.value)}
              className="min-h-[60px] resize-none"
            />
          </div>
        </div>

        <DialogFooter className="pt-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isSubmitting}
            className="w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleApprove}
            disabled={isSubmitting || !pickupLocation.trim()}
            className="w-full sm:w-auto bg-success hover:bg-success/90"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Approving...
              </>
            ) : (
              <>
                <CheckCircle className="h-4 w-4 mr-2" />
                Approve & Send Message
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
