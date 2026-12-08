# Resultados · perfil rapido

Fecha: 2026-12-08T21:30:59.723Z · Limitador: token bucket en Redis (Lua)

**Hipótesis CONFIRMADA.**

## Criterios por corrida

| Corrida | Reservas vencidas antes de debitar | Pagos ejecutados sin débito | Debitado ≤ saldo inicial y saldo disponible nunca negativo | rps máximo hacia A / B y respuestas 429 | Todas las órdenes resueltas, sin pagos duplicados | Sin fondos: REJECTED_NO_FUNDS inmediato, sin reintento | Cumple |
|---|---|---|---|---|---|---|---|
| Reservar al aprobar · fondos 100 % · semilla 42 | ✗ 852 (876.619.000 COP) | ✗ 5 | ✓ 4.088.796.000 de 4.094.890.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | no |
| JIT · fondos 100 % · semilla 42 | ✓ 0 (0 COP) | ✓ 0 | ✓ 4.094.890.000 de 4.094.890.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 70 % · semilla 42 | ✗ 363 (356.685.000 COP) | ✓ 0 | ✓ 2.866.378.000 de 2.866.423.000 · mínimo disponible 45.000 | ✓ 86 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.157 rechazadas · 0 reintentos | no |
| JIT · fondos 70 % · semilla 42 | ✓ 0 (0 COP) | ✓ 0 | ✓ 2.866.415.000 de 2.866.423.000 · mínimo disponible 8.000 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.180 rechazadas · 0 reintentos | sí |

## Indicadores complementarios

| Corrida | Enviadas | Rechazadas al aprobar / al enviar | Reservas recreadas | Dinero retenido máximo | Primera reserva → débito (p95 / máx.) | Primer pago | Duración |
|---|---:|---:|---:|---:|---:|---:|---:|
| Reservar al aprobar · fondos 100 % · semilla 42 | 4.000 | 0 / 0 | 847 | 4.094.890.000 (100.0 % del total) | 59.3 s / 69.4 s | 0.2 s | 69.5 s |
| JIT · fondos 100 % · semilla 42 | 4.000 | 0 / 0 | 0 | 12.437.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 69.3 s |
| Reservar al aprobar · fondos 70 % · semilla 42 | 2.843 | 1.157 / 0 | 363 | 2.866.378.000 (70.0 % del total) | 41.1 s / 48.1 s | 0.1 s | 48.2 s |
| JIT · fondos 70 % · semilla 42 | 2.820 | 0 / 1.180 | 0 | 12.225.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 69.3 s |
