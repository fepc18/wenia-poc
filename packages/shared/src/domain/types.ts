// Tipos del dominio. Sin dependencias externas.

export type ProviderId = 'A' | 'B';
export const PROVIDERS: readonly ProviderId[] = ['A', 'B'] as const;

export type FundsMode = 'JIT' | 'APPROVAL';
export type LanesMode = 'PRIORITY' | 'FIFO';
export type UncertainPolicy = 'NAIVE_RETRY' | 'QUERY_NO_HOLD' | 'QUERY_HOLD_DEBIT';
export type PresetId = 'E1' | 'E2' | 'E3' | 'E4' | 'CUSTOM';
export type TimeProfileId = 'demo' | 'full';

export interface RunStrategy {
  fundsMode: FundsMode;
  lanesMode: LanesMode;
  uncertainPolicy: UncertainPolicy;
}

export interface TimeProfile {
  id: TimeProfileId;
  batches: number;
  rowsPerBatch: number;
  amountPerRow: number; // pesos
  reservationTtlMs: number;
  bStatusLagMs: number;
  individualBaseRps: number;
  individualSpikeRps: number;
  spikeStartMs: number; // desde started_at
  spikeDurationMs: number;
  /** Un incierto sin evidencia pasa a MANUAL_REVIEW tras este plazo (48 h en el diseño, S5). */
  manualReviewAfterMs: number;
}

export type RunStatus = 'ACTIVE' | 'FINISHED';

export interface Run extends RunStrategy {
  id: number;
  preset: PresetId;
  timeProfile: TimeProfile;
  balanceRatio: number;
  initialBalance: number;
  seed: number;
  individualTraffic: boolean;
  status: RunStatus;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export type BatchStatus =
  | 'UPLOADED'
  | 'VALIDATING'
  | 'PENDING_APPROVAL'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED' // archivo ilegible o que no es CSV de texto: se rechaza completo
  | 'REJECTED'; // el escaneo antimalware encontró una amenaza (S10): se rechaza completo

export interface Batch {
  id: string;
  runId: number;
  label: string;
  /** Empresa dueña del lote: el carril masivo se reparte entre empresas (S11). */
  company: string;
  fileKey: string;
  status: BatchStatus;
  createdBy: string;
  approvedBy: string | null;
  rowsTotal: number;
  rowsValid: number;
  rowsInvalid: number;
  amountTotal: number;
  createdAt: string;
  approvedAt: string | null;
  completedAt: string | null;
}

export type InstructionState =
  | 'PENDING_APPROVAL'
  | 'READY'
  | 'QUEUED'
  | 'SENDING'
  | 'SUBMITTED'
  | 'UNCERTAIN'
  | 'MANUAL_REVIEW'
  | 'REJECTED_NO_FUNDS'
  | 'CANCELLED';

/** Estados de una orden de pago que modela la PoC (subconjunto de la figura A.6). */
export const INSTRUCTION_STATES: readonly InstructionState[] = [
  'PENDING_APPROVAL',
  'READY',
  'QUEUED',
  'SENDING',
  'SUBMITTED',
  'UNCERTAIN',
  'MANUAL_REVIEW',
  'REJECTED_NO_FUNDS',
  'CANCELLED',
];

export type DebitState = 'NONE' | 'RESERVED' | 'RELEASED' | 'DEBITED' | 'UNFUNDED';

/** Orden de pago (la tabla conserva el nombre `instructions`, como en el modelo de datos del documento). */
export interface Instruction {
  id: string;
  runId: number;
  batchId: string;
  company: string;
  clientRef: string;
  bankCode: string;
  provider: ProviderId;
  amount: number;
  state: InstructionState;
  debitState: DebitState;
  attempts: number;
  /** Desde cuándo está UNCERTAIN (para escalar a MANUAL_REVIEW). */
  uncertainSince: string | null;
}

export const DEMO_USERS = ['ana', 'luis', 'carla'] as const;

/** Empresas simuladas para mostrar el reparto del carril masivo entre empresas (S11). */
export const DEMO_COMPANIES = ['EMP-1', 'EMP-2', 'EMP-3'] as const;
export type DemoCompany = (typeof DEMO_COMPANIES)[number];

export function isDemoCompany(value: unknown): value is DemoCompany {
  return typeof value === 'string' && (DEMO_COMPANIES as readonly string[]).includes(value);
}
export type DemoUser = (typeof DEMO_USERS)[number];

export function isDemoUser(value: unknown): value is DemoUser {
  return typeof value === 'string' && (DEMO_USERS as readonly string[]).includes(value);
}
