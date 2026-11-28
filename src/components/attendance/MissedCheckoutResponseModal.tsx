import React, { useState, useEffect, useRef } from 'react';
import {
  Clock,
  Calendar,
  UserCheck,
  AlertCircle,
} from 'lucide-react';
import type { MissedPunchInquiry } from '../../types/attendance';
import { attendanceService } from '../../services/attendanceService';
import { useToast } from '../../context/ToastContext';
import { CustomTimePicker } from '../ui/CustomTimePicker';
import { Button } from '../ui/button';
import { focusFirstError } from '../../utils/formFocus';
import { FormDialog, FormDialogHeader, FormDialogBody } from '../ui/FormDialogLayout';
import { FormFooter } from '../ui/FormFooter';

interface MissedCheckoutResponseModalProps {
  isOpen: boolean;
  inquiry: MissedPunchInquiry | null;
  onClose: () => void;
  onSuccess: () => void;
}

const QUICK_REASONS = [
  'Forgot to punch out before logging off',
  'Power / internet outage before checkout',
  'System closed shift automatically in morning',
  'Worked overtime and forgot to punch out',
];

export const MissedCheckoutResponseModal: React.FC<MissedCheckoutResponseModalProps> = ({
  isOpen,
  inquiry,
  onClose,
  onSuccess,
}) => {
  const { addToast } = useToast();
  const formRef = useRef<HTMLFormElement>(null);
  const hasEditedCheckOutRef = useRef(false);
  const [checkOut, setCheckOut] = useState<string>('18:30');
  const [reason, setReason] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !inquiry) return;
    setFieldErrors({});
    setServerError(null);
    setHasSubmitted(false);
    hasEditedCheckOutRef.current = false;
    const cachedEnd = attendanceService.getCachedTodayStatus()?.data?.shift?.end_time?.substring(0, 5);
    setCheckOut(cachedEnd || '18:30');
    setReason('');

    let cancelled = false;
    Promise.allSettled([attendanceService.getShifts(), attendanceService.getTodayStatus()]).then(
      ([shiftsRes, todayRes]) => {
        if (cancelled || hasEditedCheckOutRef.current) return;
        const shifts = shiftsRes.status === 'fulfilled' ? shiftsRes.value : [];
        const todayShift = todayRes.status === 'fulfilled' ? todayRes.value?.shift : null;
        const matched =
          (inquiry.shift_name && shifts.find((s) => s.name === inquiry.shift_name)) ||
          todayShift;
        if (matched?.end_time) {
          setCheckOut(matched.end_time.substring(0, 5));
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [isOpen, inquiry]);

  if (!isOpen || !inquiry) return null;

  const validate = (): Record<string, string> => {
    const errs: Record<string, string> = {};
    if (!checkOut.trim()) {
      errs.checkOut = 'Please provide a valid check-out time.';
    }
    if (!reason.trim() || reason.trim().length < 3) {
      errs.reason = 'Please provide a reason explaining why you missed punching out.';
    }
    return errs;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setHasSubmitted(true);
    setServerError(null);

    const errs = validate();
    setFieldErrors(errs);

    if (Object.keys(errs).length > 0) {
      setTimeout(() => {
        if (formRef.current) focusFirstError(formRef.current);
      }, 50);
      return;
    }

    setIsSubmitting(true);

    try {
      const res = await attendanceService.respondToMissedPunchInquiry(inquiry.id, {
        check_out: checkOut.trim(),
        reason: reason.trim(),
      });
      addToast(
        'Checkout recorded',
        res.message || 'Your attendance has been successfully regularized.',
        'success'
      );
      onSuccess();
      onClose();
    } catch (err: any) {
      const msg = err.response?.data?.detail || err.message || 'Failed to submit check-out time.';
      setServerError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <FormDialog
      isOpen={isOpen && Boolean(inquiry)}
      onClose={onClose}
      maxWidth="xl"
      className="max-w-[560px]"
    >
      <FormDialogHeader
        title="Missed checkout inquiry"
        subtitle="Provide your check-out time to regularize this shift"
        icon={<Clock className="w-5 h-5 text-warning-fg" />}
        onClose={onClose}
      />
      <form ref={formRef} onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 min-h-0">
        <FormDialogBody className="space-y-4">
          {/* Shift Details Banner */}
          <div className="p-3.5 bg-subtle rounded-md border border-border space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-fg-muted flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-fg-muted" />
                Date:
              </span>
              <span className="font-semibold text-fg font-numeric">
                {inquiry.date}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-fg-muted flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-fg-muted" />
                Assigned shift:
              </span>
              <span className="font-medium text-fg">
                {inquiry.shift_name || 'Standard shift'}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-fg-muted flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-success-fg" />
                Punch in recorded:
              </span>
              <span className="font-semibold text-success-fg font-numeric">
                {inquiry.punch_in || 'Recorded'}
              </span>
            </div>

            {inquiry.requested_by_name && (
              <div className="pt-2 border-t border-border text-micro text-fg-muted flex items-center justify-between">
                <span>Requested by:</span>
                <span className="font-medium text-fg">
                  {inquiry.requested_by_name}
                </span>
              </div>
            )}
          </div>

          {/* Input: Checkout Time */}
          <div>
            <label className="block text-label font-medium text-fg mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-fg-muted" />
                <span>What time did you finish / check out? *</span>
              </span>
            </label>
            <CustomTimePicker
              value={checkOut}
              onChange={(val) => {
                hasEditedCheckOutRef.current = true;
                setCheckOut(val);
                if (hasSubmitted && val.trim()) {
                  setFieldErrors((prev) => { const n = { ...prev }; delete n.checkOut; return n; });
                }
              }}
              error={fieldErrors.checkOut}
              placeholder="e.g. 08:00 PM"
            />
          </div>

          {/* Quick reasons */}
          <div>
            <span className="block text-small font-medium text-fg-muted mb-1.5">
              Quick suggestions:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_REASONS.map((qr) => (
                <button
                  key={qr}
                  type="button"
                  onClick={() => {
                    setReason(qr);
                    if (hasSubmitted) {
                      setFieldErrors((prev) => { const n = { ...prev }; delete n.reason; return n; });
                    }
                  }}
                  className="text-micro px-2 py-1 rounded-md border border-border bg-surface hover:bg-hover text-fg-2 transition-colors cursor-pointer"
                >
                  {qr}
                </button>
              ))}
            </div>
          </div>

          {/* Input: Reason */}
          <div>
            <label className="block text-label font-medium text-fg mb-1.5 flex items-center justify-between">
              <span>Reason for missed checkout *</span>
            </label>
            <textarea
              name="reason"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (hasSubmitted && e.target.value.trim().length >= 3) {
                  setFieldErrors((prev) => { const n = { ...prev }; delete n.reason; return n; });
                }
              }}
              aria-invalid={!!fieldErrors.reason}
              placeholder="Briefly explain why you missed punching out..."
              rows={3}
              className={`w-full px-3 py-2 bg-surface border rounded-md text-xs text-fg placeholder:text-fg-faint focus-visible:focus-ring ${
                fieldErrors.reason ? 'border-danger-bd ring-1 ring-danger-bd' : 'border-border-strong'
              }`}
            />
            {fieldErrors.reason && (
              <div className="mt-1 flex items-center gap-1.5 text-xs text-danger-fg" role="alert">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{fieldErrors.reason}</span>
              </div>
            )}
          </div>

        </FormDialogBody>
        <FormFooter
          errorCount={Object.keys(fieldErrors).length}
          onFocusFirst={() => {
            if (formRef.current) focusFirstError(formRef.current);
          }}
          serverError={serverError}
        >
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={isSubmitting}
          >
            Submit checkout
          </Button>
        </FormFooter>
      </form>
    </FormDialog>
  );
};
