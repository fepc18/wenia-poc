'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { PRESETS } from '@poc/shared/domain';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { useCreateRun, type CreateRunBody } from '@/lib/client';

type Preset = CreateRunBody['preset'];

export function RunForm() {
  const router = useRouter();
  const create = useCreateRun();
  const [preset, setPreset] = useState<Preset>('E4');
  const [custom, setCustom] = useState<NonNullable<CreateRunBody['custom']>>({ fundsMode: 'JIT', lanesMode: 'PRIORITY', uncertainPolicy: 'QUERY_HOLD_DEBIT' });
  const [timeProfile, setTimeProfile] = useState<'demo' | 'full'>('demo');
  const [ratio, setRatio] = useState(100);
  const [seed, setSeed] = useState(42);
  const [individual, setIndividual] = useState(true);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate(
      { preset, custom: preset === 'CUSTOM' ? custom : undefined, timeProfile, balanceRatio: ratio / 100, seed, individualTraffic: individual },
      { onSuccess: (r) => router.push(`/runs/${r.run.id}`) },
    );
  };

  const select = 'rounded-md border border-border bg-card px-2 py-1.5 text-sm focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none';

  return (
    <Card title="Nueva corrida">
      <form onSubmit={onSubmit} className="space-y-4">
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Configuración (sección 10.3)</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(['E4', 'E3', 'E2', 'E1'] as const).map((p) => (
              <label key={p} className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-indigo-50">
                <input type="radio" name="preset" value={p} checked={preset === p} onChange={() => setPreset(p)} className="mt-1" />
                <span>{PRESETS[p].label}</span>
              </label>
            ))}
            <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-indigo-50">
              <input type="radio" name="preset" value="CUSTOM" checked={preset === 'CUSTOM'} onChange={() => setPreset('CUSTOM')} className="mt-1" />
              <span>Personalizada</span>
            </label>
          </div>
        </fieldset>

        {preset === 'CUSTOM' ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-sm">
              Fondos
              <select className={select} value={custom.fundsMode} onChange={(e) => setCustom({ ...custom, fundsMode: e.target.value as 'JIT' | 'APPROVAL' })}>
                <option value="JIT">JIT</option>
                <option value="APPROVAL">Reserva al aprobar</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Carriles
              <select className={select} value={custom.lanesMode} onChange={(e) => setCustom({ ...custom, lanesMode: e.target.value as 'PRIORITY' | 'FIFO' })}>
                <option value="PRIORITY">Prioridad + tope masivo</option>
                <option value="FIFO">FIFO compartida</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Respuesta incierta
              <select
                className={select}
                value={custom.uncertainPolicy}
                onChange={(e) => setCustom({ ...custom, uncertainPolicy: e.target.value as NonNullable<CreateRunBody['custom']>['uncertainPolicy'] })}
              >
                <option value="QUERY_HOLD_DEBIT">Consultar + retener débito</option>
                <option value="QUERY_NO_HOLD">Consultar sin retener</option>
                <option value="NAIVE_RETRY">Reintento a ciegas</option>
              </select>
            </label>
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-4">
          <label className="flex flex-col gap-1 text-sm">
            Perfil de tiempo
            <select className={select} value={timeProfile} onChange={(e) => setTimeProfile(e.target.value as 'demo' | 'full')}>
              <option value="demo">Demo: 2 × 5.000 filas, TTL 60 s, retraso B 120 s</option>
              <option value="full">Completo: 2 × 50.000 filas, TTL 15 min, retraso B 30 min</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Saldo (% del total de los lotes)
            <input type="number" min={5} max={200} step={5} value={ratio} onChange={(e) => setRatio(Number(e.target.value))} className={select} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Semilla
            <input type="number" min={1} max={1000000} value={seed} onChange={(e) => setSeed(Number(e.target.value))} className={select} />
          </label>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input type="checkbox" checked={individual} onChange={(e) => setIndividual(e.target.checked)} />
            Tráfico individual (5 rps, pico 80 rps)
          </label>
        </div>

        <div className="flex items-center gap-3">
          <Button type="submit" loading={create.isPending}>
            Crear corrida
          </Button>
          {create.error ? (
            <p role="alert" className="text-sm text-destructive">
              {create.error.message}
            </p>
          ) : null}
        </div>
      </form>
    </Card>
  );
}
