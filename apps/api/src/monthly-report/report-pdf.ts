import { readFileSync } from 'node:fs';
import { buffer } from 'node:stream/consumers';
import PDFDocument from 'pdfkit';

import { visualRuns, wrapText } from './pdf-text.js';
import { dirhams, monthLabel, previousLabel, type FileSection, type FileValue, type ReportFile } from './report-file-lines.js';

const MARGIN = 42;
const INK = '#18181b';
const MUTED = '#52525b';
const RULE = '#d4d4d8';
const LOGO_SIZE = 52;
const UNAVAILABLE = 'Non disponible';
const columns = [
  { title: 'Nombre', width: 62 },
  { title: 'Montant (MAD)', width: 88 },
  { title: 'Nombre avant', width: 62 },
  { title: 'Montant avant (MAD)', width: 92 },
];
const widthOf = (shown: readonly { width: number }[]) => shown.reduce((total, { width }) => total + width, 0);
const definitions: readonly [string, string][] = [
  ['Encaissé', 'paiements reçus pendant la période, moins les paiements annulés pendant la période.'],
  ['Abonnements, assurance et frais', 'ce que ces paiements ont réglé. Ces montants font partie de l’encaissé et ne s’y ajoutent pas.'],
  ['Impayés', 'abonnements enregistrés et non payés à la fin de la période. Ceux des membres archivés sont comptés à part.'],
  ['Argent rendu', 'argent remis aux membres pendant la période après une annulation.'],
  ['Reste à rendre', 'argent encore gardé à la fin de la période pour un paiement annulé ou remplacé.'],
  ['Écarts de caisse', 'argent compté moins argent attendu à la fermeture des caisses. Le nombre est celui des caisses avec un écart.'],
  ['Inscriptions', 'nouveaux membres. Les membres importés sont comptés à part.'],
  ['Renouvellements', 'nouvel abonnement d’un membre qui en avait déjà un.'],
  ['Retours', 'membres réactivés après un archivage.'],
  ['Départs', 'membres archivés avec la réponse « Ne revient pas ».'],
  ['Formules', 'abonnements vendus pendant la période. L’argent est celui des paiements de la période, même pour une vente plus ancienne.'],
  ['Offres', 'paiements faits avec l’offre, et l’argent de leurs abonnements.'],
  [UNAVAILABLE, 'GymTrack n’enregistrait pas encore cette information.'],
];

let fonts: { regular: Buffer; bold: Buffer } | undefined;

function loadFonts() {
  fonts ??= {
    regular: readFileSync(new URL(import.meta.resolve('@expo-google-fonts/ibm-plex-sans-arabic/400Regular/IBMPlexSansArabic_400Regular.ttf'))),
    bold: readFileSync(new URL(import.meta.resolve('@expo-google-fonts/ibm-plex-sans-arabic/600SemiBold/IBMPlexSansArabic_600SemiBold.ttf'))),
  };
  return fonts;
}

function cells(value: FileValue): [string, string] {
  return [
    value?.count === undefined ? '' : String(value.count),
    value?.amountMinor === undefined ? '' : dirhams(value.amountMinor, '\u00a0'),
  ];
}

type TextStyle = { size?: number; bold?: boolean; color?: string };

class ReportPage {
  private readonly pdf: PDFKit.PDFDocument;
  private readonly width: number;
  private y = MARGIN;

  constructor(title: string, author: string, createdAt: Date) {
    const { regular, bold } = loadFonts();
    this.pdf = new PDFDocument({
      size: 'A4', margin: 0, bufferPages: true, lang: 'fr', font: '',
      info: { Title: title, Author: author, Creator: 'GymTrack', CreationDate: createdAt },
    });
    this.pdf.registerFont('regular', regular);
    this.pdf.registerFont('bold', bold);
    this.width = this.pdf.page.width - 2 * MARGIN;
  }

  private style({ size = 9, bold = false, color = INK }: TextStyle): number {
    this.pdf.font(bold ? 'bold' : 'regular').fontSize(size).fillColor(color);
    return size * 1.5;
  }

  private measure(text: string): number {
    return visualRuns(text).reduce((width, run) => width + this.pdf.widthOfString(run, { features: [] }), 0);
  }

  private draw(text: string, x: number, y: number): void {
    for (const run of visualRuns(text)) {
      this.pdf.text(run, x, y, { features: [], lineBreak: false });
      x += this.pdf.widthOfString(run, { features: [] });
    }
  }

  private room(height: number): boolean {
    if (this.y + height <= this.pdf.page.height - MARGIN - 20) return true;
    this.pdf.addPage();
    this.y = MARGIN;
    return false;
  }

  private wrapped(text: string, style: TextStyle, x = MARGIN): { lines: string[]; height: number } {
    const height = this.style(style);
    return { lines: wrapText(text, this.width + MARGIN - x, (part) => this.measure(part)), height };
  }

  paragraph(text: string, style: TextStyle = {}, x = MARGIN): void {
    const { lines, height } = this.wrapped(text, style, x);
    for (const line of lines) {
      this.room(height);
      this.draw(line, x, this.y);
      this.y += height;
    }
  }

  header(file: ReportFile, logo: Buffer | null): void {
    const x = logo ? MARGIN + LOGO_SIZE + 14 : MARGIN;
    if (logo) this.pdf.image(logo, MARGIN, this.y, { fit: [LOGO_SIZE, LOGO_SIZE] });
    this.paragraph(file.gymName, { size: 17, bold: true }, x);
    this.paragraph(`Rapport mensuel · ${monthLabel(file.month)} · ${file.siteName ?? 'Tous les sites'}`, { size: 11 }, x);
    this.y = Math.max(this.y, MARGIN + (logo ? LOGO_SIZE : 0)) + 10;
    if (!file.finished) this.paragraph('Mois en cours : ce rapport n’est pas terminé. Ses nombres vont encore changer.', { size: 10, bold: true });
    this.paragraph(`« Avant » est la période ${previousLabel(file.previous)}.`, { color: MUTED });
  }

  private tableHead(title: string): void {
    this.style({ bold: true, size: 11 });
    this.draw(title, MARGIN, this.y);
    this.style({ size: 8, color: MUTED });
    this.cells(columns.map((column) => column.title), this.y + 3);
    this.y += 19;
    this.rule();
  }

  private rule(): void {
    this.pdf.moveTo(MARGIN, this.y).lineTo(MARGIN + this.width, this.y).lineWidth(0.5).strokeColor(RULE).stroke();
    this.y += 3;
  }

  private cells(values: readonly string[], y: number): void {
    let right = MARGIN + this.width - widthOf(columns);
    for (const [index, { width }] of columns.entries()) {
      const value = values[index] ?? '';
      right += width;
      this.draw(value, right - this.measure(value), y);
    }
  }

  private values(values: readonly FileValue[], y: number): void {
    this.cells(values.flatMap(cells), y);
    let left = MARGIN + this.width - widthOf(columns);
    for (const [index, value] of values.entries()) {
      const width = widthOf(columns.slice(index * 2, index * 2 + 2));
      if (!value) this.draw(UNAVAILABLE, left + (width - this.measure(UNAVAILABLE)) / 2, y);
      left += width;
    }
  }

  table({ title, lines, empty }: FileSection): void {
    this.y += 12;
    this.room(60);
    this.tableHead(title);
    if (!lines.length && empty) this.paragraph(empty, { color: MUTED });
    const labelWidth = this.width - widthOf(columns) - 8;
    for (const line of lines) {
      const height = this.style({});
      const label = wrapText(line.label, labelWidth, (part) => this.measure(part));
      if (!this.room(label.length * height)) this.tableHead(`${title} (suite)`);
      this.style({});
      for (const [index, part] of label.entries()) this.draw(part, MARGIN, this.y + index * height);
      this.values([line.value, line.before], this.y);
      this.y += label.length * height + 2;
    }
  }

  definitions(): void {
    this.y += 14;
    const block: [string, TextStyle][] = [
      ['Définitions', { size: 11, bold: true }],
      ...definitions.map(([name, text]): [string, TextStyle] => [`${name} : ${text}`, { size: 8, color: MUTED }]),
    ];
    this.room(block.reduce((total, [text, style]) => {
      const { lines, height } = this.wrapped(text, style);
      return total + lines.length * height;
    }, 0));
    for (const [text, style] of block) this.paragraph(text, style);
  }

  async finish(createdAt: Date): Promise<Buffer> {
    const { start, count } = this.pdf.bufferedPageRange();
    const date = new Intl.DateTimeFormat('fr-MA', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Africa/Casablanca' }).format(createdAt);
    for (let index = 0; index < count; index += 1) {
      this.pdf.switchToPage(start + index);
      this.style({ size: 8, color: MUTED });
      const y = this.pdf.page.height - MARGIN - 8;
      const page = `Page ${index + 1} sur ${count}`;
      this.draw(`Créé avec GymTrack le ${date}`, MARGIN, y);
      this.draw(page, MARGIN + this.width - this.measure(page), y);
    }
    const bytes = buffer(this.pdf);
    this.pdf.end();
    return bytes;
  }
}

export async function reportPdf(file: ReportFile, logo: Buffer | null): Promise<Buffer> {
  const page = new ReportPage(`Rapport mensuel, ${monthLabel(file.month)}`, file.gymName, file.createdAt);
  page.header(file, logo);
  for (const section of file.sections) page.table(section);
  page.definitions();
  return page.finish(file.createdAt);
}
