import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';

export type ReceiptDetails = {
  siteName: string;
  timezone: string;
  memberCode: string | null;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
};

type PaymentReceiptDetails = ReceiptDetails & { receiptNumber?: string };

type ReceiptDetailsRow = Omit<PaymentReceiptDetails, 'memberCode'> & {
  paymentId: string;
  memberCode: number | null;
};

export async function readReceiptDetails(
  tx: DatabaseTransaction,
  organizationId: string,
  paymentIds: readonly string[],
): Promise<Map<string, PaymentReceiptDetails>> {
  const rows = await tx.execute<ReceiptDetailsRow>(sql`
    SELECT receipt.payment_id AS "paymentId", receipt.site_name AS "siteName", receipt.timezone, receipt.member_code AS "memberCode",
      receipt.full_name AS "fullName", receipt.first_name AS "firstName", receipt.last_name AS "lastName",
      receipt.period_start::text AS "periodStart", receipt.period_end::text AS "periodEnd",
      receipt.receipt_number::text AS "receiptNumber"
    FROM private.payment_receipt_details(
      ${organizationId}::uuid, string_to_array(${paymentIds.join(',')}::text, ',')::uuid[]
    ) AS receipt
  `);
  return new Map(rows.map(({ paymentId, memberCode, ...details }) =>
    [paymentId, { ...details, memberCode: memberCode?.toString() ?? null }]));
}
