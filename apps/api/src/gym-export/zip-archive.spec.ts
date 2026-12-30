import { describe, expect, it } from 'vitest';
import { csvRecords, zipEntries } from '../../test/support/zip-entries.js';
import { ZipArchive } from './zip-archive.js';

const createdAt = new Date('2026-12-29T10:20:30Z');

describe('ZIP archive', () => {
  it('keeps every file, its accents and its Arabic letters', async () => {
    const archive = new ZipArchive(createdAt, 1_000_000);
    await archive.add('équipe.csv', ['Prénom;', 'سارة\r\n']);
    await archive.add('vide.csv', []);
    await archive.add('grand.csv', Array.from({ length: 5_000 }, (_, line) => `${line};Karim\r\n`));

    const entries = zipEntries(Buffer.concat(archive.finish()));

    expect([...entries.keys()]).toEqual(['équipe.csv', 'vide.csv', 'grand.csv']);
    expect(entries.get('équipe.csv')).toBe('Prénom;سارة\r\n');
    expect(entries.get('vide.csv')).toBe('');
    expect(entries.get('grand.csv')?.split('\r\n')).toHaveLength(5_001);
  });

  it('reads every cell including escaped quotes, semicolons and multi-line values', () => {
    expect(csvRecords('\uFEFF"Nom";"Note"\r\n"A""B";"C;\r\nD"\r\n')).toEqual([{Nom:'A"B',Note:'C;\r\nD'}]);
    expect(()=>csvRecords('\uFEFF"Nom"\r\n"Broken')).toThrow('Unterminated CSV cell');
  });

  it('refuses a file that passes the size limit', async () => {
    const archive = new ZipArchive(createdAt, 100);
    await expect(archive.add('membres.csv', [crypto.randomUUID().repeat(2), ...Array.from({ length: 20 }, () => crypto.randomUUID())]))
      .rejects.toMatchObject({ response: { code: 'GYM_EXPORT_TOO_LARGE' } });
  });

  it('passes on the error of its source', async () => {
    async function* broken() {
      yield 'Nom\r\n';
      await Promise.resolve();
      throw new Error('source failed');
    }
    await expect(new ZipArchive(createdAt, 1_000).add('membres.csv', broken())).rejects.toThrow('source failed');
  });
});
