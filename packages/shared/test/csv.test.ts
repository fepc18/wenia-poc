import { describe, expect, it } from 'vitest';
import { parse } from 'csv-parse/sync';
import { generateSampleCsv, isPlainUtf8Text, neutralizeFormula, routeBank, scanContent, validateRow } from '../src/domain';

const row = (over: Record<string, string> = {}) => ({
  client_ref: 'R-1',
  beneficiary_name: 'Ana Pérez',
  beneficiary_account: '123456789',
  bank_code: '0001',
  amount: '100000',
  ...over,
});

describe('validateRow', () => {
  it('acepta una fila válida y la enruta a A', () => {
    const r = validateRow(row(), new Set());
    expect(r.ok && r.row.provider).toBe('A');
  });

  it.each([
    [{ amount: '' }, 'amount'],
    [{ amount: '-5' }, 'amount'],
    [{ amount: '1.5' }, 'amount'],
    [{ client_ref: 'con espacio' }, 'client_ref'],
    [{ beneficiary_account: 'abc' }, 'beneficiary_account'],
    [{ bank_code: '9999' }, 'SIN_COBERTURA'],
  ])('rechaza %o', (over, msg) => {
    const r = validateRow(row(over), new Set());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(msg);
  });

  it('rechaza referencias repetidas en el mismo lote', () => {
    const seen = new Set<string>();
    expect(validateRow(row(), seen).ok).toBe(true);
    const r = validateRow(row(), seen);
    expect(r.ok).toBe(false);
  });
});

describe('routeBank', () => {
  it('nunca enruta un banco a los dos proveedores', () => {
    expect(routeBank('0051')).toBe('B');
    expect(routeBank('0000')).toBeNull();
  });
});

describe('generateSampleCsv', () => {
  it('genera el número de filas pedido con ~65 % hacia A y las inválidas pedidas', () => {
    const csv = generateSampleCsv({ rows: 5000, invalidRows: 20, amount: 100000, seed: 42, prefix: 'T' });
    const records = parse(csv, { columns: true }) as Record<string, string>[];
    expect(records).toHaveLength(5000);
    const seen = new Set<string>();
    const results = records.map((r) => validateRow(r, seen));
    const valid = results.filter((r) => r.ok);
    expect(results.length - valid.length).toBe(20);
    const shareA = valid.filter((r) => r.ok && r.row.provider === 'A').length / valid.length;
    expect(shareA).toBeGreaterThan(0.62);
    expect(shareA).toBeLessThan(0.68);
  });

  it('es determinista con la misma semilla', () => {
    const a = generateSampleCsv({ rows: 50, invalidRows: 0, amount: 1, seed: 7, prefix: 'X' });
    const b = generateSampleCsv({ rows: 50, invalidRows: 0, amount: 1, seed: 7, prefix: 'X' });
    expect(a).toBe(b);
  });
});

describe('neutralizeFormula', () => {
  it('antepone comilla a textos que una hoja de cálculo interpretaría como fórmula', () => {
    expect(neutralizeFormula('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`);
    expect(neutralizeFormula('normal')).toBe('normal');
  });
});

describe('escaneo antimalware (doble de GuardDuty, S10)', () => {
  it('detecta la firma de prueba EICAR del lote de malware de ejemplo', () => {
    const csv = generateSampleCsv({ rows: 10, invalidRows: 0, amount: 1000, seed: 1, prefix: 'T', eicar: true });
    expect(scanContent(csv)).toBe('THREATS_FOUND');
    expect(scanContent(generateSampleCsv({ rows: 10, invalidRows: 0, amount: 1000, seed: 1, prefix: 'T' }))).toBe('NO_THREATS_FOUND');
  });
  it('solo acepta texto UTF-8 sin bytes nulos', () => {
    expect(isPlainUtf8Text(Buffer.from('a,b\n1,2\n', 'utf8'))).toBe(true);
    expect(isPlainUtf8Text(Buffer.from([0x61, 0x00, 0x62]))).toBe(false);
    expect(isPlainUtf8Text(Buffer.from([0xff, 0xfe, 0x41]))).toBe(false);
  });
  it('la ruta sale de la matriz de cobertura versionada', () => {
    expect(routeBank('0001', { version: 'x', banks: { A: [], B: ['0001'] }, preference: ['A', 'B'] })).toBe('B');
  });
});
