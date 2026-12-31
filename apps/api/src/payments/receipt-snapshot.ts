import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';

export type ReceiptSnapshot = {
  receiptNumber: string; gymName: string; siteName: string; memberName: string; memberCode: string;
  memberFirstName: string | null; memberLastName: string | null; collectorName: string;
  planName: string | null; periodStart: string | null; periodEnd: string | null;
  membershipFree: boolean; namesCopiedOn: string | null;
};

export function receiptSnapshotColumn(organizationId: string | SQLWrapper, paymentId: string | SQLWrapper): SQL<ReceiptSnapshot | null> {
  return sql<ReceiptSnapshot | null>`(SELECT jsonb_build_object('receiptNumber',receipt.receipt_number::text,
    'gymName',receipt.gym_name,'siteName',receipt.site_name,'memberName',receipt.member_name,'memberCode',receipt.member_code::text,
    'memberFirstName',receipt.member_first_name,'memberLastName',receipt.member_last_name,'collectorName',receipt.collector_name,
    'planName',receipt.plan_name,'periodStart',receipt.period_start::text,'periodEnd',receipt.period_end::text,
    'membershipFree',receipt.membership_free,'namesCopiedOn',receipt.names_copied_on::text)
    FROM app.payment_receipts receipt WHERE receipt.organization_id=${organizationId}::uuid AND receipt.payment_id=${paymentId}::uuid)`;
}

export function receiptNumberColumn(organizationId: string | SQLWrapper, paymentId: string | SQLWrapper) {
  return sql<string | null>`(SELECT receipt_number::text FROM app.payment_receipts receipt
    WHERE receipt.organization_id=${organizationId}::uuid AND receipt.payment_id=${paymentId}::uuid)`;
}

export function receiptSnapshotFields(snapshot: ReceiptSnapshot | null | undefined) {
  return snapshot ? { receiptNumber: snapshot.receiptNumber, gymName: snapshot.gymName, collectorName: snapshot.collectorName,
    ...(snapshot.membershipFree ? { membershipFree: true } : {}),
    ...(snapshot.namesCopiedOn ? { namesCopiedOn: snapshot.namesCopiedOn } : {}) } : {};
}

export function receiptMemberNames(snapshot: ReceiptSnapshot | null | undefined) {
  return snapshot ? { fullName: snapshot.memberName, firstName: snapshot.memberFirstName ?? snapshot.memberName, lastName: snapshot.memberLastName ?? '' } : {};
}

export async function readReceiptSnapshot(tx: DatabaseTransaction, organizationId: string, id: string) {
  const [row] = await tx.execute<{ snapshot: ReceiptSnapshot | null }>(sql`SELECT ${receiptSnapshotColumn(organizationId,id)} AS snapshot`);
  return row?.snapshot ?? null;
}
