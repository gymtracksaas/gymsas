export interface GymtrackSupportWhatsapp {
  readonly phone: string;
  readonly displayPhone: string;
  readonly digits: string;
  readonly href: string;
}

function normalizeSupportPhone(value: string): string | null {
  const text = value.trim().replace(/[ \u00a0\u202f.-]/g, '');
  const compact = text.replace(/[()]/g, '');
  if (!/^\+?[0-9]+$/.test(compact) || /^00[5-7][0-9]{8}$/.test(compact)) return null;
  const number = compact.replace(/^00/, '+').replace(/^\+(3[123]|4[149])0/, '+$1');
  const moroccan = /^(?:\+?2120?|0)?([5-7][0-9]{8})$/.exec(number);
  if (moroccan) return `+212${moroccan[1]}`;
  if (text.includes('(0)') && !/^\+(?:3[123]|4[149])/.test(number)) return null;
  return /^\+(?!212|(?:3[123]|4[149])0)[1-9][0-9]{7,14}$/.test(number) ? number : null;
}

function formatReadableSupportPhone(phone: string): string {
  const moroccan = /^\+212([5-7])([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})$/.exec(phone);
  if (moroccan) {
    return `+212 ${moroccan[1]} ${moroccan[2]} ${moroccan[3]} ${moroccan[4]} ${moroccan[5]}`;
  }
  return phone;
}

export function resolveGymtrackSupportWhatsapp(raw?: string | null): GymtrackSupportWhatsapp | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const phone = normalizeSupportPhone(raw);
  if (!phone) return null;
  const digits = phone.slice(1);
  return {
    phone,
    displayPhone: formatReadableSupportPhone(phone),
    digits,
    href: `https://wa.me/${digits}`,
  };
}
