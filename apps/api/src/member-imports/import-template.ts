import { deflateRawSync } from 'node:zlib';

const TEMPLATE_HEADERS = [
  'Nom complet',
  'Téléphone',
  'Email',
  'Formule',
  'Date de fin',
] as const;

const TEMPLATE_EXAMPLES: ReadonlyArray<readonly [string, string, string, string, string]> = [
  ['Fatima Zahra El Alami', '0600000001', 'fatima.alami@exemple.ma', 'Mensuel', '15/03/2027'],
  ['Youssef Benali', '+212600000002', 'youssef.benali@exemple.ma', 'Trimestriel', '30/06/2027'],
  ['أمينة الإدريسي', '600000003', '', 'Annuel', ''],
];

const GUIDE_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['Rubrique', 'Explication'],
  ['Nom complet', 'Obligatoire. Écrivez le nom tel qu’il figure dans votre liste, en une seule colonne (ex. Fatima Zahra El Alami).'],
  ['Téléphone', 'Format marocain ou international (0600000001, 600000001 ou +212600000001). Si Excel supprime le zéro initial, GymTrack ajoute +212 automatiquement.'],
  ['Email', 'Optionnel. Laissez vide si le membre n’a pas d’adresse email.'],
  ['Formule et Date de fin', 'Si vous indiquez une Formule ET une Date de fin, le membre est importé avec cette formule active jusqu’à cette date. Si vous indiquez uniquement la Formule, GymTrack calcule la fin selon la durée de la formule. Si vous laissez les deux vides, le membre est importé sans abonnement actif. Une Date de fin sans Formule sera signalée comme erreur.'],
  ['Format des dates', 'Utilisez JJ/MM/AAAA (ex. 15/03/2027), AAAA-MM-JJ (ex. 2027-03-15) ou une vraie date Excel. Une date ambiguë est refusée.'],
  ['Limites du fichier', 'Formats acceptés : CSV, XLSX et XLS. Maximum 5 Mo et 2 000 lignes par fichier.'],
];

function escapeCsvCell(value: string): string {
  const safe = /^[\s\p{Cf}]*[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/u.test(value)
    ? "'" + value
    : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function colLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  const rowXml = rows
    .map((cells, rowIdx) => {
      const r = rowIdx + 1;
      const cellsXml = cells
        .map((raw, colIdx) => {
          const safe = /^[\s\p{Cf}]*[=+\-@\uff1d\uff0b\uff0d\uff20]/u.test(raw)
            ? "'" + raw
            : raw;
          const ref = `${colLetters(colIdx)}${r}`;
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(safe)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r}">${cellsXml}</row>`;
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rowXml}</sheetData>` +
    '</worksheet>'
  );
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = (CRC_TABLE[(crc ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildZipBuffer(files: ReadonlyArray<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const compressed = deflateRawSync(file.content);
    const checksum = crc32(file.content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(file.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(file.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export function buildImportTemplateCsv(): Buffer {
  const rows: string[][] = [
    [...TEMPLATE_HEADERS, 'Guide Formule + Date de fin (à ignorer à l’import)'],
    [
      ...(TEMPLATE_EXAMPLES[0] ?? []),
      'Formule + Date de fin = formule active jusqu’à cette date (ex. 15/03/2027).',
    ],
    [
      ...(TEMPLATE_EXAMPLES[1] ?? []),
      'Téléphone accepté : 06..., 6... ou +2126... Dates : JJ/MM/AAAA ou AAAA-MM-JJ.',
    ],
    [
      ...(TEMPLATE_EXAMPLES[2] ?? []),
      'Formule sans Date de fin = durée par défaut. Les deux vides = sans abonnement actif.',
    ],
  ];
  const body = rows.map((row) => row.map(escapeCsvCell).join(';')).join('\r\n') + '\r\n';
  return Buffer.from('\uFEFF' + body, 'utf8');
}

export function buildImportTemplateXlsx(): Buffer {
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '</Types>';

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbook =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets>' +
    '<sheet name="Membres" sheetId="1" r:id="rId1"/>' +
    '<sheet name="Mode d&#39;emploi" sheetId="2" r:id="rId2"/>' +
    '</sheets>' +
    '</workbook>';

  const workbookRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
    '</Relationships>';

  const membersSheet = buildWorksheetXml([TEMPLATE_HEADERS, ...TEMPLATE_EXAMPLES]);
  const guideSheet = buildWorksheetXml(GUIDE_ROWS);

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(membersSheet, 'utf8') },
    { name: 'xl/worksheets/sheet2.xml', content: Buffer.from(guideSheet, 'utf8') },
  ]);
}
