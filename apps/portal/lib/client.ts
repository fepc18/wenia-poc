'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import type { Batch, Criterion, DemoUser, Run, RunMetrics, StateCounts } from '@poc/shared/domain';

// ---------- Usuario simulado (localStorage) ----------

const USER_KEY = 'poc-demo-user';
const listeners = new Set<() => void>();

function readUser(): DemoUser {
  if (typeof window === 'undefined') return 'ana';
  const v = window.localStorage.getItem(USER_KEY);
  return v === 'luis' || v === 'carla' ? v : 'ana';
}

export function useDemoUser(): [DemoUser, (u: DemoUser) => void] {
  const user = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    readUser,
    () => 'ana' as DemoUser,
  );
  const set = useCallback((u: DemoUser) => {
    window.localStorage.setItem(USER_KEY, u);
    listeners.forEach((l) => l());
  }, []);
  return [user, set];
}

// ---------- Cliente HTTP ----------

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

async function api<T>(path: string, init: RequestInit & { user?: DemoUser } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.user) headers.set('x-demo-user', init.user);
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json');
  const res = await fetch(path, { ...init, headers, cache: 'no-store' });
  const body = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } } & T;
  if (!res.ok) throw new ApiError(res.status, body.error?.code ?? 'HTTP', body.error?.message ?? `Error ${res.status}`);
  return body;
}

export type RunWithResults = Run & { results: unknown };

export interface MetricsResponse {
  metrics: RunMetrics;
  criteria: Criterion[];
  snapshot: boolean;
}

export interface BatchDetailResponse {
  batch: Batch;
  errors: { row: number; reason: string }[];
  counts: StateCounts;
  availableBalance: number | null;
  exceedsBalance: boolean;
  errorsFileAvailable: boolean;
}

// ---------- Hooks (React Query) ----------

export function useRuns() {
  return useQuery({ queryKey: ['runs'], queryFn: () => api<{ runs: RunWithResults[] }>('/api/runs'), refetchInterval: 3000 });
}

export function useRun(id: number) {
  return useQuery({
    queryKey: ['run', id],
    queryFn: () => api<{ run: RunWithResults; batches: Batch[] }>(`/api/runs/${id}`),
    refetchInterval: (q) => (q.state.data?.run.status === 'FINISHED' ? false : 1000),
  });
}

export function useMetrics(id: number, active: boolean) {
  return useQuery({
    queryKey: ['metrics', id],
    queryFn: () => api<MetricsResponse>(`/api/runs/${id}/metrics`),
    refetchInterval: active ? 1000 : false,
  });
}

export function useBatch(id: string) {
  return useQuery({
    queryKey: ['batch', id],
    queryFn: () => api<BatchDetailResponse>(`/api/batches/${id}`),
    refetchInterval: (q) => (['COMPLETED', 'CANCELLED', 'FAILED', 'REJECTED'].includes(q.state.data?.batch.status ?? '') ? false : 1500),
  });
}

export interface CreateRunBody {
  preset: 'E1' | 'E2' | 'E3' | 'E4' | 'CUSTOM';
  custom?: { fundsMode: 'JIT' | 'APPROVAL'; lanesMode: 'PRIORITY' | 'FIFO'; uncertainPolicy: 'NAIVE_RETRY' | 'QUERY_NO_HOLD' | 'QUERY_HOLD_DEBIT' };
  timeProfile: 'demo' | 'full';
  balanceRatio: number;
  seed: number;
  individualTraffic: boolean;
}

export function useCreateRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateRunBody) => api<{ run: Run }>('/api/runs', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['runs'] }),
  });
}

export function useFinishRun(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api(`/api/runs/${id}/finish`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries(),
  });
}

/** Idempotency-Key por clic: si la red reintenta la misma solicitud, la API no crea lotes duplicados. */
const newIdempotencyKey = () => `ui-${crypto.randomUUID()}`;

export function useGenerateBatches(runId: number, user: DemoUser) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (g: { count: number; invalidRows: number; eicar?: boolean }) =>
      api<{ batches: Batch[] }>(`/api/runs/${runId}/batches`, {
        method: 'POST',
        user,
        headers: { 'idempotency-key': newIdempotencyKey() },
        body: JSON.stringify({ generate: g }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['run', runId] }),
  });
}

export function useUploadBatch(runId: number, user: DemoUser) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, company }: { file: File; company: string }) => {
      const form = new FormData();
      form.set('file', file);
      form.set('company', company);
      return api<{ batches: Batch[] }>(`/api/runs/${runId}/batches`, {
        method: 'POST',
        user,
        headers: { 'idempotency-key': newIdempotencyKey() },
        body: form,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['run', runId] }),
  });
}

export function useBatchAction(user: DemoUser) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'approve' | 'cancel' }) => api(`/api/batches/${id}/${action}`, { method: 'POST', user }),
    onSuccess: () => qc.invalidateQueries(),
  });
}
