/**
 * Issue #1096 — `singleLineText` newline collapsing for comment tables.
 */
import { singleLineText, tableCellText } from '../src/markdown';

describe('singleLineText (Issue #1096)', () => {
  it('leaves a plain single-line value unchanged', () => {
    expect(singleLineText('USDC trustline')).toBe('USDC trustline');
  });

  it('collapses LF, CR and CRLF to a single space', () => {
    expect(singleLineText('a\nb')).toBe('a b');
    expect(singleLineText('a\rb')).toBe('a b');
    expect(singleLineText('a\r\nb')).toBe('a b');
  });

  it('collapses a run of line breaks and surrounding whitespace into one space', () => {
    expect(singleLineText('a \r\n\r\n\t b')).toBe('a b');
    expect(singleLineText('a\n\n\nb\r\n c')).toBe('a b c');
  });

  it('keeps whitespace that is not next to a line break', () => {
    expect(singleLineText('a  b\tc')).toBe('a  b\tc');
  });

  it('trims leading and trailing whitespace and line breaks', () => {
    expect(singleLineText('\r\n  value  \n')).toBe('value');
  });

  it('returns an empty string for null, undefined and blank input', () => {
    expect(singleLineText(null)).toBe('');
    expect(singleLineText(undefined)).toBe('');
    expect(singleLineText('')).toBe('');
    expect(singleLineText(' \r\n\t ')).toBe('');
  });

  it('stringifies numbers and booleans', () => {
    expect(singleLineText(0)).toBe('0');
    expect(singleLineText(12.5)).toBe('12.5');
    expect(singleLineText(false)).toBe('false');
  });

  it('does not escape pipes, and leaves already-escaped pipes alone', () => {
    expect(singleLineText('a|b')).toBe('a|b');
    expect(singleLineText('a\\|b\nc')).toBe('a\\|b c');
  });

  it('produces a value that keeps a table row on one line once escaped', () => {
    const cell = tableCellText('line one\r\nline | two');
    expect(cell).toBe('line one line \\| two');
    expect(cell).not.toMatch(/[\r\n]/);
  });
});
