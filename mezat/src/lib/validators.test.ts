import { describe, expect, it } from 'vitest';
import { isValidIban, isValidTckn, isValidVkn, normalizePhone } from './validators';

describe('validators', () => {
  it('T.C. Kimlik No', () => { expect(isValidTckn('10000000146')).toBe(true); expect(isValidTckn('10000000147')).toBe(false); expect(isValidTckn('01234567890')).toBe(false); expect(isValidTckn('123')).toBe(false); });
  it('Vergi No', () => { expect(isValidVkn('1234567890')).toBe(true); expect(isValidVkn('1234567891')).toBe(false); expect(isValidVkn('abc')).toBe(false); });
  it('IBAN (mod-97)', () => { expect(isValidIban('TR33 0006 1005 1978 6457 8413 26')).toBe(true); expect(isValidIban('TR330006100519786457841327')).toBe(false); expect(isValidIban('DE89370400440532013000')).toBe(false); });
  it('telefon normalizasyonu', () => { expect(normalizePhone('0555 123 45 67')).toBe('+905551234567'); expect(normalizePhone('5551234567')).toBe('+905551234567'); expect(normalizePhone('+90 555 123 45 67')).toBe('+905551234567'); });
});
