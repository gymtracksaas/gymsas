"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import type {
  CurrentGymSubscription,
  GymSubscriptionPayment,
  PaymentCancelPreview,
} from "@/lib/api/admin-subscriptions";
import {
  cancelGymPaymentAction,
  previewCancelGymPaymentAction,
  recordGymPaymentAction,
  type SubscriptionActionState,
} from "../../../subscription-actions";
import { AdminBadge } from "../../../_components/admin-badge";
import { dateInputValue, formatMad, subscriptionDate } from "../../../_components/subscription-text";
import { inputClass, labelClass } from "./form-controls";

const INITIAL_STATE: SubscriptionActionState = { error: null, saved: 0 };

function addOneMonth(dateStr: string): string {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
  const [year, month, day] = parts;
  const targetMonth = month === 12 ? 1 : month + 1;
  const targetYear = month === 12 ? year + 1 : year;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

function defaultNewEnd(currentEndsOn: string | null, paidOn: string): string {
  const base = currentEndsOn && paidOn <= currentEndsOn ? currentEndsOn : paidOn;
  return addOneMonth(base);
}

function RecordPaymentForm({
  organizationId,
  subscriptionId,
  currentEndsOn,
  today,
}: {
  organizationId: string;
  subscriptionId: string;
  currentEndsOn: string | null;
  today: string;
}) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [paidOn, setPaidOn] = useState(today);
  const [newEndsOn, setNewEndsOn] = useState(() => defaultNewEnd(currentEndsOn, today));
  const [state, action, pending] = useActionState(
    async (previous: SubscriptionActionState, formData: FormData) => {
      const next = await recordGymPaymentAction(organizationId, subscriptionId, previous, formData);
      if (next.saved > previous.saved && !next.error) {
        setRequestId(crypto.randomUUID());
      }
      return next;
    },
    INITIAL_STATE,
  );

  return (
    <form action={action} className="space-y-4 rounded-xl border border-border bg-background/60 p-4">
      <h3 className="text-sm font-semibold">Record a gym payment</h3>
      <p className="text-xs text-muted-foreground">
        A payment starts at the end of the current period if still running, or on the payment date if already ended. Gym Caisse totals are never affected.
      </p>
      <input name="id" type="hidden" value={requestId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="payment-amount">Amount (MAD)</label>
          <input className={inputClass} id="payment-amount" inputMode="decimal" name="amount" placeholder="250" required />
        </div>
        <div>
          <label className={labelClass} htmlFor="payment-date">Payment date</label>
          <input
            className={inputClass}
            id="payment-date"
            name="paidOn"
            onChange={(event) => {
              const nextPaidOn = event.target.value;
              setPaidOn(nextPaidOn);
              setNewEndsOn(defaultNewEnd(currentEndsOn, nextPaidOn));
            }}
            required
            type="date"
            value={paidOn}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="payment-method-note">Method note</label>
          <input className={inputClass} id="payment-method-note" maxLength={200} name="methodNote" placeholder="Bank transfer ref #1234" required />
        </div>
        <div>
          <label className={labelClass} htmlFor="payment-new-end">New end date</label>
          <input
            className={inputClass}
            id="payment-new-end"
            name="newEndsOn"
            onChange={(event) => setNewEndsOn(event.target.value)}
            required
            type="date"
            value={newEndsOn}
          />
        </div>
      </div>
      <Button disabled={pending} size="operational" type="submit">{pending ? "Recording..." : "Record payment"}</Button>
      {state.error ? <p className="text-xs text-destructive" role="alert">{state.error}</p> : state.saved > 0 ? <p className="text-xs text-success-foreground" role="status">Payment recorded.</p> : null}
    </form>
  );
}

function CancelPaymentPanel({
  organizationId,
  payment,
}: {
  organizationId: string;
  payment: GymSubscriptionPayment;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [preview, setPreview] = useState<PaymentCancelPreview | null>(null);
  const [confirmedEndsOn, setConfirmedEndsOn] = useState("");

  async function loadPreview() {
    setOpen(true);
    setLoading(true);
    setPreviewError("");
    const result = await previewCancelGymPaymentAction(organizationId, payment.id);
    setLoading(false);
    if (!result.ok) {
      setPreview(null);
      setPreviewError(result.message);
      return;
    }
    setPreview(result.preview);
    setConfirmedEndsOn(result.preview.proposedEndsOn ?? "");
  }

  const [state, action, pending] = useActionState(
    async (previous: SubscriptionActionState, formData: FormData) => {
      const next = await cancelGymPaymentAction(organizationId, payment.id, previous, formData);
      if (next.saved > previous.saved && !next.error) {
        setOpen(false);
      } else if (next.error && next.error.includes("recalculated")) {
        await loadPreview();
      }
      return next;
    },
    INITIAL_STATE,
  );

  if (!open) {
    return (
      <Button onClick={loadPreview} size="compact" type="button" variant="outline">
        Cancel payment
      </Button>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-warning-border bg-card p-3">
      {loading ? (
        <p className="text-xs text-muted-foreground" role="status">Recalculating end date...</p>
      ) : previewError ? (
        <div className="space-y-2">
          <p className="text-xs text-destructive" role="alert">{previewError}</p>
          <Button onClick={() => setOpen(false)} size="compact" type="button" variant="outline">Close</Button>
        </div>
      ) : preview?.alreadyCancelled ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground" role="status">This payment was already cancelled.</p>
          <Button onClick={() => setOpen(false)} size="compact" type="button" variant="outline">Close</Button>
        </div>
      ) : preview ? (
        <form action={action} className="space-y-3">
          <input name="expectedTimelineVersion" type="hidden" value={preview.timelineVersion} />
          <div>
            <label className={labelClass} htmlFor={`cancel-reason-${payment.id}`}>Cancellation reason</label>
            <input
              className={inputClass}
              id={`cancel-reason-${payment.id}`}
              maxLength={300}
              name="reason"
              placeholder="Wrong amount or duplicate entry"
              required
            />
          </div>
          {preview.hasLaterEvents ? (
            <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
              <p className="text-xs font-medium text-foreground">
                A later payment or extension exists. Proposed end date: {preview.proposedEndsOn ?? "No end date"}.
              </p>
              <div>
                <label className={labelClass} htmlFor={`confirm-end-${payment.id}`}>Confirm or adjust end date</label>
                <input
                  className={inputClass}
                  id={`confirm-end-${payment.id}`}
                  name="confirmedEndsOn"
                  onChange={(event) => setConfirmedEndsOn(event.target.value)}
                  type="date"
                  value={confirmedEndsOn}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor={`correction-reason-${payment.id}`}>Adjustment reason (if changed)</label>
                <input
                  className={inputClass}
                  id={`correction-reason-${payment.id}`}
                  maxLength={300}
                  name="correctionReason"
                  placeholder="Optional reason for manual adjustment"
                />
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              End date will return to {preview.proposedEndsOn ?? "No end date"}.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={pending} size="compact" type="submit">{pending ? "Cancelling..." : "Confirm cancellation"}</Button>
            <Button onClick={() => setOpen(false)} size="compact" type="button" variant="outline">Keep payment</Button>
          </div>
          {state.error ? <p className="text-xs text-destructive" role="alert">{state.error}</p> : null}
        </form>
      ) : null}
    </div>
  );
}

export function SubscriptionPayments({
  organizationId,
  timeZone,
  today,
  current,
  payments,
}: {
  organizationId: string;
  timeZone: string;
  today: string;
  current: CurrentGymSubscription | null;
  payments: readonly GymSubscriptionPayment[];
}) {
  const currentEndsOn = current?.endsAt ? dateInputValue(current.endsAt, timeZone) : null;

  return (
    <div className="space-y-5">
      {current ? (
        <RecordPaymentForm
          key={`${current.id}-${currentEndsOn ?? "none"}`}
          currentEndsOn={currentEndsOn}
          organizationId={organizationId}
          subscriptionId={current.id}
          today={today}
        />
      ) : null}

      <div>
        <h3 className="text-sm font-semibold">Payment history</h3>
        {payments.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No payments recorded yet.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {payments.map((payment) => (
              <li className="rounded-xl border border-border bg-background/60 p-4 text-sm" key={payment.id}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      {formatMad(payment.amountMinor)} · Paid on {payment.paidOn}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Period: {payment.periodStartsOn} → {payment.newEndsOn} · Method: {payment.methodNote}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Recorded by {payment.recordedByLabel} on {subscriptionDate(payment.recordedAt, timeZone)}
                    </p>
                  </div>
                  {payment.cancelledAt ? (
                    <AdminBadge tone="critical">Cancelled</AdminBadge>
                  ) : (
                    <AdminBadge tone="positive">Valid</AdminBadge>
                  )}
                </div>
                {payment.cancelledAt ? (
                  <p className="mt-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                    Cancelled by {payment.cancelledByLabel ?? "Admin"} on {subscriptionDate(payment.cancelledAt, timeZone)} · Reason: {payment.cancellationReason}
                  </p>
                ) : (
                  <div className="mt-3">
                    <CancelPaymentPanel organizationId={organizationId} payment={payment} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
