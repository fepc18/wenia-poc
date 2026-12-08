import { z } from 'zod';
import type { ProviderId } from './types';
import { mulberry32 } from './random';
import { EICAR_SIGNATURE } from './scan';
import { COVERAGE_MATRIX, routeBank, SIN_COBERTURA, type CoverageMatrix } from './providers';

export const CSV_COLUMNS = ['client_ref', 'beneficiary_name', 'beneficiary_account', 'bank_code', 'amount'] as const;
export const MAX_ROWS = 50_000;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_AMOUNT = 100_000_000;

const rowSchema = z.object({
  client_ref: z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'client_ref: 1 a 64 caracteres [A-Za-z0-9_-]'),
  beneficiary_name: z.string().trim().min(1, 'beneficiary_name: requerido').max(120, 'beneficiary_name: máximo 120 caracteres'),
  beneficiary_account: z.string().trim().regex(/^[0-9]{6,20}$/, 'beneficiary_account: 6 a 20 dígitos'),
  bank_code: z.string().trim().regex(/^[0-9]{4}$/, 'bank_code: 4 dígitos'),
  amount: z
    .string()
    .trim()
    .regex(/^[0-9]+$/, 'amount: debe ser un entero positivo')
    .transform(Number)
    .refine((n) => n > 0 && n <= MAX_AMOUNT, `amount: entre 1 y ${MAX_AMOUNT}`),
});

export interface ValidRow {
  clientRef: string;
  beneficiary: string;
  bankCode: string;
  /** Ruta preliminar por cobertura; queda fija desde el primer intento de envío. */
  provider: ProviderId;
  amount: number;
}

export type RowResult = { ok: true; row: ValidRow } | { ok: false; reason: string };

/**
 * Valida una fila. `seenRefs` detecta referencias repetidas dentro del lote.
 * La cobertura viene del Provider Gateway (matriz versionada); si ningún proveedor cubre, `SIN_COBERTURA`.
 */
export function validateRow(
  raw: Record<string, string | undefined>,
  seenRefs: Set<string>,
  coverage: CoverageMatrix = COVERAGE_MATRIX,
): RowResult {
  const parsed = rowSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues.map((i) => i.message).join('; ') };
  }
  const r = parsed.data;
  const provider = routeBank(r.bank_code, coverage);
  if (!provider) return { ok: false, reason: `${SIN_COBERTURA}: ningún proveedor cubre el banco ${r.bank_code}` };
  if (seenRefs.has(r.client_ref)) return { ok: false, reason: 'client_ref repetida en el lote' };
  seenRefs.add(r.client_ref);
  return {
    ok: true,
    row: { clientRef: r.client_ref, beneficiary: r.beneficiary_name, bankCode: r.bank_code, provider, amount: r.amount },
  };
}

/** Neutraliza inyección de fórmulas al mostrar o exportar texto que vino del CSV. */
export function neutralizeFormula(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

export interface SampleOptions {
  rows: number;
  invalidRows: number;
  amount: number;
  seed: number;
  prefix: string;
  shareA?: number; // 0.65 por defecto
  /** Agrega la firma de prueba EICAR para demostrar el rechazo del lote por el escaneo antimalware. */
  eicar?: boolean;
}

/** Genera un CSV de ejemplo: 65 % hacia bancos de A y 35 % hacia bancos de B. */
export function generateSampleCsv(opts: SampleOptions): string {
  const rnd = mulberry32(opts.seed);
  const shareA = opts.shareA ?? 0.65;
  const lines: string[] = [CSV_COLUMNS.join(',')];
  const invalidEvery = opts.invalidRows > 0 ? Math.max(1, Math.floor(opts.rows / opts.invalidRows)) : 0;
  let invalidLeft = opts.invalidRows;
  for (let i = 0; i < opts.rows; i++) {
    const toA = rnd() < shareA;
    const banks = toA ? COVERAGE_MATRIX.banks.A : COVERAGE_MATRIX.banks.B;
    const bank = banks[Math.floor(rnd() * banks.length)] ?? banks[0]!;
    const account = String(100000000 + Math.floor(rnd() * 899999999));
    let ref = `${opts.prefix}-${String(i + 1).padStart(6, '0')}`;
    let amount = String(opts.amount);
    if (invalidLeft > 0 && invalidEvery > 0 && i % invalidEvery === invalidEvery - 1) {
      // Alterna dos tipos de error: monto vacío y referencia repetida.
      if (invalidLeft % 2 === 0) amount = '';
      else ref = `${opts.prefix}-${String(i).padStart(6, '0')}`;
      invalidLeft--;
    }
    lines.push([ref, `Beneficiario ${i + 1}`, account, bank, amount].join(','));
  }
  if (opts.eicar) lines.push(`EICAR-TEST,${EICAR_SIGNATURE},000000000,0001,1`);
  return lines.join('\n') + '\n';
}
