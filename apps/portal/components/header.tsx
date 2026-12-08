'use client';

import Link from 'next/link';
import { DEMO_USERS, type DemoUser } from '@poc/shared/domain';
import { useDemoUser } from '@/lib/client';

const ROLE: Record<DemoUser, string> = { ana: 'preparadora', luis: 'aprobador', carla: 'aprobadora' };

export function Header() {
  const [user, setUser] = useDemoUser();
  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3">
        <Link href="/" className="font-semibold">
          Wenia · Disbursements PoC
        </Link>
        <div className="flex items-center gap-4 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-muted">Usuario</span>
            <select
              value={user}
              onChange={(e) => setUser(e.target.value as DemoUser)}
              className="rounded-md border border-border bg-card px-2 py-1 focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
            >
              {DEMO_USERS.map((u) => (
                <option key={u} value={u}>
                  {u} ({ROLE[u]})
                </option>
              ))}
            </select>
          </label>
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900" title="Sin autenticación real ni datos reales">
            ● Entorno simulado
          </span>
        </div>
      </div>
    </header>
  );
}
