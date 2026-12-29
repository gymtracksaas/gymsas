import { describe, expect, it } from 'vitest';
import { messageTextInput, messageTextTarget } from './message-text.js';

const save = (message: string, body: unknown, closing: unknown = null) => messageTextInput(message, 'fr', { body, closing });
const refused = expect.objectContaining({ message: 'Invalid request' });

describe('message text rules', () => {
  it.each([
    ['welcome', ['prenom', 'salle', 'code', 'date']],
    ['ending', ['prenom', 'salle', 'code', 'date']],
    ['comeback', ['prenom', 'salle', 'code', 'date']],
    ['unpaid', ['prenom', 'salle', 'code', 'montant']],
    ['receipt', ['prenom', 'salle', 'code']],
    ['closure', ['prenom', 'salle', 'code', 'date']],
  ])('accepts only the details of %s', (message, allowed) => {
    for (const detail of ['prenom', 'salle', 'code', 'date', 'montant', 'telephone', 'Prenom', ' prenom', '']) {
      const body = `Bonjour {${detail}}`;
      if (allowed.includes(detail)) expect(save(message, body).body).toBe(body);
      else expect(() => save(message, body)).toThrow(refused);
    }
  });

  it('refuses any other brace', () => {
    for (const body of ['{', '}', '{prenom', 'prenom}', '{{prenom}}', '{pre{code}nom}', '}{', '{prenom} {']) {
      expect(() => save('welcome', body)).toThrow(refused);
    }
  });

  it('counts characters, not bytes or UTF-16 units', () => {
    for (const character of ['a', 'س', '💪']) {
      expect(save('welcome', character.repeat(600)).body).toBe(character.repeat(600));
      expect(() => save('welcome', character.repeat(601))).toThrow(refused);
      const part = character.repeat(250);
      expect(save('receipt', part, part)).toMatchObject({ body: part, closing: part });
      expect(() => save('receipt', character.repeat(251))).toThrow(refused);
      expect(() => save('receipt', 'ok', character.repeat(251))).toThrow(refused);
    }
  });

  it('normalizes line breaks and the edges, and keeps the rest', () => {
    expect(save('welcome', ' \r\nÀ bientôt\r\n\r\nمرحبا\r👨‍👩‍👧 \n').body).toBe('À bientôt\n\nمرحبا\n👨‍👩‍👧');
  });

  it('refuses unsafe characters, empty parts and wrong types', () => {
    for (const body of ['', ' \n ', 'a\tb', 'a\u0000b', 'a\u001bb', 'a\u0085b', 'a\ud83d', '\udcaab', null, 5, ['a']]) {
      expect(() => save('receipt', body)).toThrow(refused);
      if (body !== null) expect(() => save('receipt', 'ok', body)).toThrow(refused);
    }
  });

  it('keeps the closing for the receipt', () => {
    expect(save('receipt', 'Merci {prenom}', null).closing).toBeNull();
    for (const message of ['welcome', 'ending', 'comeback', 'unpaid', 'closure']) {
      expect(() => save(message, 'Bonjour', 'Merci')).toThrow(refused);
    }
  });

  it('requires exactly the known message, language and fields', () => {
    expect(messageTextTarget('unpaid', 'darija')).toEqual({ message: 'unpaid', language: 'darija' });
    for (const [message, language] of [['insurance', 'fr'], ['welcome', 'ar'], ['Welcome', 'fr'], [undefined, 'fr']]) {
      expect(() => messageTextTarget(message, language)).toThrow(refused);
    }
    for (const input of [null, [], {}, { body: 'a' }, { closing: null }, { body: 'a', closing: null, siteId: 'b' }]) {
      expect(() => messageTextInput('welcome', 'fr', input)).toThrow(refused);
    }
  });
});
