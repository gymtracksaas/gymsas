import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { boolean, date, enumValue, nullable, uuid } from '../customer-domain/validation/scalars.js';

const MAX_STORED_PHONE_LENGTH = 30;

export type ReminderCheck = {
  purpose: 'reminder';
  phone: string | null;
  periodId: string | null;
  dateKind: 'membership-end' | 'payment-due';
  date: string;
  ended: boolean;
  amountMinor: string | null;
};

export type ReceiptCheck = {
  purpose: 'receipt';
  phone: string | null;
  paymentId: string | null;
  startDate: string;
  endDate: string;
};

export type ClosureCheck = {
  purpose: 'closure';
  phone: string | null;
  endDate: string;
};

export type MessageCheck = ReminderCheck | ReceiptCheck | ClosureCheck;

export type MessageSubject =
  | Pick<ReminderCheck, 'purpose' | 'dateKind' | 'periodId'>
  | Pick<ReceiptCheck, 'purpose' | 'paymentId'>
  | Pick<ClosureCheck, 'purpose'>;

export type MessageCheckRow = {
  phone: string | null;
  membershipStatus: 'active' | 'expired' | 'cancelled' | 'suspended';
  startDate: string;
  endDate: string;
  ended: boolean;
  hasSuccessor: boolean;
  periodStatus: 'expected' | 'exempt' | 'cancelled' | null;
  dueDate: string | null;
  priceMinor: bigint | null;
  settlementId: string | null;
};

type MessageCheckRights = { periods: boolean; payments: boolean };

type ReminderDetails = {
  purpose: 'reminder';
  status: 'current' | 'settled' | 'renewed' | 'cancelled';
  ended: boolean;
  endDate: string;
  dueDate: string | null;
  amountMinor: string | null;
};

type ReceiptDetails = {
  purpose: 'receipt';
  status: 'valid' | 'cancelled';
  startDate: string;
  endDate: string;
};

type ClosureDetails = {
  purpose: 'closure';
  endDate: string;
};

export type MessageCheckAnswer =
  | { result: 'ready'; phone: string }
  | { result: 'phone-changed'; phone: string | null }
  | { result: 'details-changed'; phone: string | null; details: ReminderDetails | ReceiptDetails | ClosureDetails }
  | { result: 'details-hidden' };

function storedPhone(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_STORED_PHONE_LENGTH) invalidRequest();
  return value;
}

function minorUnits(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value)) invalidRequest();
  return value;
}

export function messageCheckInput(value: unknown): MessageCheck {
  const reminderKeys = ['purpose', 'phone', 'periodId', 'dateKind', 'date', 'ended', 'amountMinor'];
  const receiptKeys = ['purpose', 'phone', 'paymentId', 'startDate', 'endDate'];
  const closureKeys = ['purpose', 'phone', 'endDate'];
  const { purpose } = bodyRecord(value, [...reminderKeys, ...receiptKeys, ...closureKeys]);
  if (purpose === 'reminder') {
    const body = bodyRecord(value, reminderKeys);
    required(body, reminderKeys);
    const periodId = nullable(uuid)(body.periodId);
    const dateKind = enumValue(['membership-end', 'payment-due'])(body.dateKind);
    if (dateKind === 'payment-due' && periodId === null) invalidRequest();
    return {
      purpose,
      phone: nullable(storedPhone)(body.phone),
      periodId,
      dateKind,
      date: date(body.date),
      ended: boolean(body.ended),
      amountMinor: nullable(minorUnits)(body.amountMinor),
    };
  }
  if (purpose === 'closure') {
    const body = bodyRecord(value, closureKeys);
    required(body, closureKeys);
    return {
      purpose,
      phone: nullable(storedPhone)(body.phone),
      endDate: date(body.endDate),
    };
  }
  if (purpose !== 'receipt') invalidRequest();
  const body = bodyRecord(value, receiptKeys);
  required(body, receiptKeys);
  return {
    purpose,
    phone: nullable(storedPhone)(body.phone),
    paymentId: nullable(uuid)(body.paymentId),
    startDate: date(body.startDate),
    endDate: date(body.endDate),
  };
}

function phoneAnswer(current: string | null, submitted: string | null): MessageCheckAnswer {
  return current !== null && current === submitted
    ? { result: 'ready', phone: current }
    : { result: 'phone-changed', phone: current };
}

export function reminderStatus(row: MessageCheckRow, dateKind: ReminderCheck['dateKind'], owes: boolean): ReminderDetails['status'] {
  if (dateKind === 'payment-due') {
    if (row.periodStatus === null || row.periodStatus === 'cancelled') return 'cancelled';
    return owes ? 'current' : 'settled';
  }
  if (row.membershipStatus === 'cancelled') return 'cancelled';
  return !owes && row.hasSuccessor ? 'renewed' : 'current';
}

function decideReminder(row: MessageCheckRow, check: ReminderCheck, rights: MessageCheckRights): MessageCheckAnswer {
  if (!rights.periods && (check.dateKind === 'payment-due' || check.amountMinor !== null)) {
    return { result: 'details-hidden' };
  }
  const phone = row.phone || null;
  const amountMinor = rights.periods && row.periodStatus === 'expected' && row.settlementId === null
    ? row.priceMinor?.toString() ?? null
    : null;
  const dueDate = rights.periods ? row.dueDate : null;
  const status = reminderStatus(row, check.dateKind, amountMinor !== null);
  const currentDate = check.dateKind === 'payment-due' ? dueDate : row.endDate;
  const sameWording = check.dateKind === 'payment-due' || amountMinor !== null || row.ended === check.ended;
  if (status === 'current' && currentDate === check.date && sameWording && amountMinor === check.amountMinor) {
    return phoneAnswer(phone, check.phone);
  }
  return {
    result: 'details-changed',
    phone,
    details: { purpose: 'reminder', status, ended: row.ended, endDate: row.endDate, dueDate, amountMinor },
  };
}

function receiptStillValid(row: MessageCheckRow, paymentId: string | null): boolean {
  return paymentId === null
    ? row.periodStatus === 'exempt'
    : row.periodStatus === 'expected' && row.settlementId !== null;
}

function decideReceipt(row: MessageCheckRow, check: ReceiptCheck, rights: MessageCheckRights): MessageCheckAnswer {
  const valid = receiptStillValid(row, check.paymentId);
  if (!valid && !rights.payments) return { result: 'details-hidden' };
  const phone = row.phone || null;
  if (valid && row.startDate === check.startDate && row.endDate === check.endDate) {
    return phoneAnswer(phone, check.phone);
  }
  return {
    result: 'details-changed',
    phone,
    details: {
      purpose: 'receipt',
      status: valid ? 'valid' : 'cancelled',
      startDate: row.startDate,
      endDate: row.endDate,
    },
  };
}

function decideClosure(row: MessageCheckRow, check: ClosureCheck): MessageCheckAnswer {
  const phone = row.phone || null;
  if (row.endDate === check.endDate) return phoneAnswer(phone, check.phone);
  return {
    result: 'details-changed',
    phone,
    details: { purpose: 'closure', endDate: row.endDate },
  };
}

export function decideMessageCheck(row: MessageCheckRow, check: MessageCheck, rights: MessageCheckRights): MessageCheckAnswer {
  if (check.purpose === 'closure') return decideClosure(row, check);
  return check.purpose === 'reminder'
    ? decideReminder(row, check, rights)
    : decideReceipt(row, check, rights);
}
