import { RunForm } from '@/components/run-form';
import { RunsTable } from '@/components/runs-table';

export default function HomePage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Corridas de la PoC</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Cada corrida reinicia Accounts, los proveedores y el limitador, y ejecuta los lotes con una configuración de la sección 10.3.
          Solo puede haber una corrida activa.
        </p>
      </div>
      <RunForm />
      <RunsTable />
    </div>
  );
}
