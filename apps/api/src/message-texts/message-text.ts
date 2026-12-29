import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { enumValue } from '../customer-domain/validation/scalars.js';
import {
  messageTextLanguages,
  messageTextMessages,
} from '../database/schema/organization-message-texts.schema.js';

type Message = (typeof messageTextMessages)[number];
type Language = (typeof messageTextLanguages)[number];

export type MessageText = {
  message: Message;
  language: Language;
  body: string;
  closing: string | null;
};

const MAX_TEXT_LENGTH = 600;
const MAX_RECEIPT_TEXT_LENGTH = 250;
const TEXT_KEYS = ['body', 'closing'] as const;
const UNSAFE_CHARACTER = /[^\P{Cc}\n]|\p{Cs}/u;

const memberDetails = ['prenom', 'salle', 'code'] as const;
const membershipDetails = [...memberDetails, 'date'] as const;

const allowedDetails: Record<Message, readonly string[]> = {
  welcome: membershipDetails,
  ending: membershipDetails,
  comeback: membershipDetails,
  unpaid: [...memberDetails, 'montant'],
  receipt: memberDetails,
  closure: membershipDetails,
};

function template(value: unknown, message: Message): string {
  if (typeof value !== 'string') invalidRequest();
  const text = value.replace(/\r\n?/g, '\n').trim();
  const limit = message === 'receipt' ? MAX_RECEIPT_TEXT_LENGTH : MAX_TEXT_LENGTH;
  if (text === '' || Array.from(text).length > limit || UNSAFE_CHARACTER.test(text)) invalidRequest();
  const rest = text.replace(/\{([^{}]*)\}/g, (detail, name: string) =>
    allowedDetails[message].includes(name) ? '' : detail);
  if (/[{}]/.test(rest)) invalidRequest();
  return text;
}

export function messageTextTarget(message: unknown, language: unknown): Pick<MessageText, 'message' | 'language'> {
  return { message: enumValue(messageTextMessages)(message), language: enumValue(messageTextLanguages)(language) };
}

export function messageTextInput(rawMessage: unknown, rawLanguage: unknown, value: unknown): MessageText {
  const { message, language } = messageTextTarget(rawMessage, rawLanguage);
  const input = bodyRecord(value, TEXT_KEYS);
  required(input, TEXT_KEYS);
  if (input.closing !== null && message !== 'receipt') invalidRequest();
  return {
    message,
    language,
    body: template(input.body, message),
    closing: input.closing === null ? null : template(input.closing, message),
  };
}
