import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodeProfilePhoto } from '../profile-photos/photo-processing.js';
import { visualRuns, wrapText } from './pdf-text.js';
import { reportCsv } from './report-csv.js';
import { reportFileInput } from './report-file-input.js';
import { dirhams, reportFileSections, type ReportFile, type ReportNumbers } from './report-file-lines.js';
import { readReportLogo } from './report-logo.js';
import { reportPdf } from './report-pdf.js';

const money = (count: number, amountMinor: string) => ({ count, amountMinor });
const numbers: ReportNumbers = {
  collected: { amountMinor: '150000', paid: money(4, '170000'), cancelled: money(1, '-20000') },
  membershipsMinor: '145000', insurance: money(0, '0'),
  fees: { amountMinor: '5000', items: [{ id: 'fee', name: 'Badge', ...money(1, '5000') }] },
  offers: [{ id: 'offer', name: '=Rentrée', ...money(2, '-5000') }],
  cashReturned: money(0, '0'), cashToReturn: null, unpaid: money(1, '20000'), unpaidArchived: money(0, '0'),
  registrations: 3, importedMembers: 0, renewals: 2,
  plans: [{ id: 'gym', name: 'Musculation', ...money(3, '100000') }, { id: 'ar', name: 'اشتراك شهري', ...money(2, '45000') }],
  returns: 1, departures: { count: 1, reasons: [{ reason: 'price', count: 1 }] },
  automaticArchives: 0, cashDifferences: money(1, '-10000'),
};
const before: ReportNumbers = { ...numbers, returns: null, plans: [{ id: 'old', name: 'Yoga', ...money(6, '90000') }] };
const file = (overrides: Partial<ReportFile> = {}): ReportFile => ({
  gymName: 'نادي القوة', month: '2026-11', finished: true, siteName: null, previous: { month: '2026-10', days: null },
  sections: reportFileSections(numbers, before, false), createdAt: new Date('2026-12-01T10:00:00Z'), ...overrides,
});
const rows = (csv: Buffer) => csv.toString('utf8').slice(1).trimEnd().split('\r\n')
  .map((line) => line.slice(1, -1).split('";"'));

describe('reportFileSections', () => {
  it('keeps the order of the plans and adds a plan of the month before with zero', () => {
    const plans = reportFileSections(numbers, before, false).find(({ title }) => title === 'Formules')?.lines;
    expect(plans).toEqual([
      { label: 'Musculation', value: money(3, '100000'), before: money(0, '0') },
      { label: 'اشتراك شهري', value: money(2, '45000'), before: money(0, '0') },
      { label: 'Yoga', value: money(0, '0'), before: money(6, '90000') },
    ]);
  });

  it('hides insurance only when the gym does not use it', () => {
    const shown = (used: boolean, current = numbers) => reportFileSections(current, before, used)
      .some(({ lines }) => lines.some(({ label }) => label === 'Assurance'));
    expect(shown(false)).toBe(false);
    expect(shown(true)).toBe(true);
    expect(shown(false, { ...numbers, insurance: money(1, '100') })).toBe(true);
  });
});

describe('reportCsv', () => {
  it('writes the numbers for French Excel and never as a formula', () => {
    const csv = reportCsv(file({ finished: false, siteName: 'Centre', previous: { month: '2026-10', days: 12 } }));
    expect(csv.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const lines = rows(csv);
    const month = ['novembre 2026', 'En cours', 'Centre'];
    const period = 'octobre 2026, 12 premiers jours seulement';
    expect(lines).toContainEqual([...month, 'Argent encaissé', 'Encaissé', '', '1500,00', period, '', '1500,00']);
    expect(lines).toContainEqual([...month, 'Caisse et impayés', 'Écarts de caisse', '1', '-100,00', period, '1', '-100,00']);
    expect(lines).toContainEqual([...month, 'Membres', 'Retours', '1', '', period, 'Non disponible', 'Non disponible']);
    expect(lines).toContainEqual([...month, 'Membres', 'Départs : Prix', '1', '', period, '1', '']);
    expect(lines).toContainEqual([...month, 'Offres', "'=Rentrée", '2', '-50,00', period, '2', '-50,00']);
    expect(new Set(lines.map((cells) => cells.length))).toEqual(new Set([10]));
  });
});

describe('reportPdf', () => {
  afterEach(() => vi.restoreAllMocks());

  async function drawn(input: ReportFile, logo: Buffer | null = null) {
    const { default: PDFDocument } = await import('pdfkit');
    const text = vi.spyOn(PDFDocument.prototype, 'text');
    const image = vi.spyOn(PDFDocument.prototype, 'image');
    const addPage = vi.spyOn(PDFDocument.prototype, 'addPage');
    const pdf = await reportPdf(input, logo);
    const placed = text.mock.calls.map(([value, x, y], index) => {
      const order = text.mock.invocationCallOrder[index] ?? 0;
      return { value: String(value), x: Number(x), y: Number(y), page: addPage.mock.invocationCallOrder.filter((added) => added < order).length };
    });
    return { pdf, placed, text: placed.map(({ value }) => value), images: image.mock.calls.length };
  }

  it('draws every line of the CSV, the definitions and the month', async () => {
    const { pdf, text, images } = await drawn(file());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    for (const { title, lines } of file().sections) {
      expect(text).toContain(title);
      for (const { label, value } of lines) {
        for (const run of visualRuns(label)) expect(text).toContain(run);
        if (value?.amountMinor) expect(text).toContain(dirhams(value.amountMinor, '\u00a0'));
      }
    }
    expect(text).toEqual(expect.arrayContaining(['نادي القوة', 'Définitions', 'Rapport mensuel · novembre 2026 · Tous les sites', 'Non disponible']));
    expect(text.some((value) => value.includes('Mois en cours'))).toBe(false);
    expect(images).toBe(0);
  });

  it('says that a running month is not finished and shows the logo', async () => {
    const { default: sharp } = await import('sharp');
    const source = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const stored = await encodeProfilePhoto({ type: 'image/png', bytes: source });
    const logo = await readReportLogo({ read: async () => stored }, { prefix: 'organizations/x', version: 'y' });
    const { text, images } = await drawn(file({ finished: false }), logo);
    expect(text.some((value) => value.startsWith('Mois en cours : ce rapport n’est pas terminé'))).toBe(true);
    expect(images).toBe(1);
  });

  it('continues a long list on the next page', async () => {
    const lines = Array.from({ length: 120 }, (_, index) => ({ label: `Formule ${index}`, value: money(1, '100'), before: null }));
    const { text } = await drawn(file({ sections: [{ title: 'Formules', lines }] }));
    expect(text).toContain('Formules (suite)');
    expect(text).toContain('Formule 119');
    expect(text.some((value) => /^Page 3 sur \d$/.test(value))).toBe(true);
  });

  it.each([
    { rows: [8, 5, 7, 0, 1], page: 2 },
    { rows: [8, 5, 7, 91, 1], page: 4 },
  ])('keeps the definitions together after tables of $rows lines', async ({ rows: sizes, page }) => {
    const sections = sizes.map((size, section) => ({
      title: `Rubrique ${section}`,
      lines: Array.from({ length: size }, (_, index) => ({ label: `Ligne ${index}`, value: money(1, '100'), before: null })),
    }));
    const { placed, text } = await drawn(file({ sections }));
    const block = placed.slice(text.indexOf('Définitions'), text.findIndex((value) => value.startsWith('Créé avec')));
    expect(block.length).toBeGreaterThan(12);
    expect(block.at(-1)?.value).toMatch(/^Non disponible : /);
    expect(new Set(block.map((line) => line.page))).toEqual(new Set([page]));
    expect(text).toContain(`Page ${page} sur ${page}`);
  });

  it('centres an unavailable value across its count and amount columns', async () => {
    const line = { label: 'Départs', value: null, before: money(3, '4500') };
    const { placed } = await drawn(file({ sections: [{ title: 'Membres', lines: [line] }] }));
    const at = (value: string) => placed.find((item) => item.value === value);
    const row = placed.filter(({ y }) => y === at('Départs')?.y).map(({ value }) => value).filter(Boolean);
    expect(row).toEqual(['Départs', '3', '45,00', 'Non disponible']);
    expect(at('Non disponible')?.x).toBeGreaterThan(at('Nombre')?.x ?? Infinity);
    expect(at('Non disponible')?.x).toBeLessThan(at('Montant (MAD)')?.x ?? 0);
  });

  it('leaves out a logo that cannot be read', async () => {
    const logo = { prefix: 'organizations/x', version: 'y' };
    expect(await readReportLogo({ read: async () => { throw new Error('offline'); } }, logo)).toBeNull();
    expect(await readReportLogo({ read: async () => Buffer.from('not an image') }, logo)).toBeNull();
    expect(await readReportLogo({ read: async () => null }, logo)).toBeNull();
  });
});

describe('the text of the PDF', () => {
  it('orders Arabic, Latin letters and digits as they are read', () => {
    expect(visualRuns('نادي القوة')).toEqual(['نادي القوة']);
    expect(visualRuns('Frais : بطاقة')).toEqual(['Frais : ', 'بطاقة']);
    expect(visualRuns('نادي 2026 Gym')).toEqual(['Gym', ' ', '2026', 'نادي ']);
    expect(visualRuns('Salle\u202e\n')).toEqual(['Salle']);
  });

  it('wraps on words and cuts a word that is too long', () => {
    const wrap = (text: string) => wrapText(text, 6, (part) => part.length);
    expect(wrap('un deux trois')).toEqual(['un', 'deux', 'trois']);
    expect(wrap('abcdefghij kl')).toEqual(['abcdef', 'ghij', 'kl']);
    expect(wrap('')).toEqual(['']);
  });
});

describe('reportFileInput', () => {
  it('accepts a month, a site and a format only', () => {
    expect(reportFileInput({ month: '2026-11', format: 'pdf' })).toEqual({ month: '2026-11', siteId: null, format: 'pdf' });
    for (const body of [null, {}, { month: '2026-11', format: 'xls' }, { month: '2026-11', format: 'csv', siteId: 'casa' },
      { month: '2026-11', format: 'csv', names: true }]) expect(() => reportFileInput(body)).toThrow();
  });
});
