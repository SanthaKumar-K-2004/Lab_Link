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
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Loader2, XCircle } from "lucide-react";

interface RejectionDialogProps {
  isOpen: boolean;
  onClose: () => void;
  requestId: string;
  itemName: string;
  studentName: string;
  studentId: string;
  onSuccess?: (reason?: string) => void;
}

export function RejectionDialog({
  isOpen,
  onClose,
  requestId,
  itemName,
  studentName,
  studentId,
  onSuccess,
}: RejectionDialogProps) {
  const { user } = useAuth();
  const { toast } = useToast();

  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleReject = async () => {
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      toast({
        variant: "destructive",
        title: "Missing Information",
        description: "Please provide a reason for rejection.",
      });
      return;
    }

    setIsSubmitting(true);

    try {
      const currentUserId =
        user?.id || (await supabase.auth.getUser()).data.user?.id;

      // Run borrow request rejection and student message creation in parallel
      const [updateRes, msgRes] = await Promise.all([
        supabase
          .from("borrow_requests")
          .update({
            status: "rejected",
            approved_by: currentUserId,
            approved_date: new Date().toISOString(),
            rejection_reason: trimmedReason,
          })
          .eq("id", requestId),
        supabase.from("borrow_messages").insert({
          borrow_request_id: requestId,
          sender_id: currentUserId,
          recipient_id: studentId,
          message_type: "rejection",
          subject: `Borrow Request Rejected: ${itemName}`,
          message: `Your request to borrow ${itemName} has been rejected.\n\nReason: ${trimmedReason}`,
        }),
      ]);

      if (updateRes.error) throw updateRes.error;
      if (msgRes.error) {
        console.error("Failed to create message:", msgRes.error);
      }

      toast({
        title: "Request Rejected",
        description: `${studentName}'s request has been rejected. They will be notified.`,
      });

      emitSync(["borrow_requests", "notifications"]);

      setReason("");
      onSuccess?.(trimmedReason);
      onClose();
    } catch (error: any) {
      console.error("Error rejecting request:", error);
      toast({
        variant: "destructive",
        title: "Rejection Failed",
        description: error.message || "Failed to reject request. Please try again.",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <XCircle className="h-5 w-5 shrink-0" />
            <span>Reject Borrow Request</span>
          </DialogTitle>
          <DialogDescription className="break-words">
            Reject <strong>{studentName}</strong>&apos;s request to borrow{" "}
            <strong>{itemName}</strong>. Please provide a reason.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2 min-w-0">
          <div className="space-y-2 min-w-0">
            <Label htmlFor="reason">Reason for Rejection *</Label>
            <Textarea
              id="reason"
              placeholder="e.g., Item not available, Insufficient quantity, Student has pending returns..."
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="min-h-[100px] resize-none"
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
            variant="destructive"
            onClick={handleReject}
            disabled={isSubmitting || !reason.trim()}
            className="w-full sm:w-auto"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Rejecting...
              </>
            ) : (
              <>
                <XCircle className="h-4 w-4 mr-2" />
                Reject Request
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
