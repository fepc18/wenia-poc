# Resultados · perfil rapido

Fecha: 2026-12-08T21:35:38.822Z · Limitador: token bucket en Redis (Lua)

**Hipótesis CONFIRMADA.**

## Criterios por corrida

| Corrida | Reservas vencidas antes de debitar | Pagos ejecutados sin débito | Debitado ≤ saldo inicial y saldo disponible nunca negativo | rps máximo hacia A / B y respuestas 429 | Todas las órdenes resueltas, sin pagos duplicados | Sin fondos: REJECTED_NO_FUNDS inmediato, sin reintento | Cumple |
|---|---|---|---|---|---|---|---|
| Reservar al aprobar · fondos 100 % · semilla 1 | ✗ 850 (876.843.000 COP) | ✗ 5 | ✓ 4.075.470.000 de 4.079.659.000 · mínimo disponible 0 | ✓ 86 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | no |
| JIT · fondos 100 % · semilla 1 | ✓ 0 (0 COP) | ✓ 0 | ✓ 4.079.659.000 de 4.079.659.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 70 % · semilla 1 | ✗ 382 (394.752.000 COP) | ✗ 2 | ✓ 2.852.635.000 de 2.855.761.300 · mínimo disponible 39.300 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.204 rechazadas · 0 reintentos | no |
| JIT · fondos 70 % · semilla 1 | ✓ 0 (0 COP) | ✓ 0 | ✓ 2.855.721.000 de 2.855.761.300 · mínimo disponible 40.300 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.201 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 100 % · semilla 2 | ✗ 850 (861.922.000 COP) | ✗ 5 | ✓ 4.082.210.000 de 4.085.371.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | no |
| JIT · fondos 100 % · semilla 2 | ✓ 0 (0 COP) | ✓ 0 | ✓ 4.085.371.000 de 4.085.371.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 70 % · semilla 2 | ✗ 413 (400.713.000 COP) | ✗ 2 | ✓ 2.859.146.000 de 2.859.759.700 · mínimo disponible 41.700 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.181 rechazadas · 0 reintentos | no |
| JIT · fondos 70 % · semilla 2 | ✓ 0 (0 COP) | ✓ 0 | ✓ 2.859.759.000 de 2.859.759.700 · mínimo disponible 700 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.217 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 100 % · semilla 3 | ✗ 852 (880.014.000 COP) | ✗ 5 | ✓ 4.123.305.000 de 4.126.450.000 · mínimo disponible 0 | ✓ 86 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | no |
| JIT · fondos 100 % · semilla 3 | ✓ 0 (0 COP) | ✓ 0 | ✓ 4.126.450.000 de 4.126.450.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 70 % · semilla 3 | ✗ 347 (366.874.000 COP) | ✗ 1 | ✓ 2.887.381.000 de 2.888.515.000 · mínimo disponible 17.000 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.219 rechazadas · 0 reintentos | no |
| JIT · fondos 70 % · semilla 3 | ✓ 0 (0 COP) | ✓ 0 | ✓ 2.888.508.000 de 2.888.515.000 · mínimo disponible 7.000 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.196 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 100 % · semilla 4 | ✗ 851 (874.574.000 COP) | ✗ 5 | ✓ 4.069.845.000 de 4.073.996.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | no |
| JIT · fondos 100 % · semilla 4 | ✓ 0 (0 COP) | ✓ 0 | ✓ 4.073.996.000 de 4.073.996.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 70 % · semilla 4 | ✗ 390 (406.223.000 COP) | ✗ 2 | ✓ 2.850.970.000 de 2.851.797.200 · mínimo disponible 2.200 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.209 rechazadas · 0 reintentos | no |
| JIT · fondos 70 % · semilla 4 | ✓ 0 (0 COP) | ✓ 0 | ✓ 2.851.775.000 de 2.851.797.200 · mínimo disponible 22.200 | ✓ 86 / 21 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.177 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 100 % · semilla 5 | ✗ 853 (875.397.000 COP) | ✗ 7 | ✓ 4.112.945.000 de 4.119.491.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | no |
| JIT · fondos 100 % · semilla 5 | ✓ 0 (0 COP) | ✓ 0 | ✓ 4.119.491.000 de 4.119.491.000 · mínimo disponible 0 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 0 rechazadas · 0 reintentos | sí |
| Reservar al aprobar · fondos 70 % · semilla 5 | ✗ 370 (371.208.000 COP) | ✗ 1 | ✓ 2.882.175.000 de 2.883.643.700 · mínimo disponible 12.700 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.198 rechazadas · 0 reintentos | no |
| JIT · fondos 70 % · semilla 5 | ✓ 0 (0 COP) | ✓ 0 | ✓ 2.883.622.000 de 2.883.643.700 · mínimo disponible 21.700 | ✓ 85 / 20 · 429: 0 | ✓ 4.000 de 4.000 · duplicados 0 | ✓ 1.212 rechazadas · 0 reintentos | sí |

## Indicadores complementarios

| Corrida | Enviadas | Rechazadas al aprobar / al enviar | Reservas recreadas | Dinero retenido máximo | Primera reserva → débito (p95 / máx.) | Primer pago | Duración |
|---|---:|---:|---:|---:|---:|---:|---:|
| Reservar al aprobar · fondos 100 % · semilla 1 | 4.000 | 0 / 0 | 845 | 4.079.659.000 (100.0 % del total) | 60.3 s / 70.3 s | 0.1 s | 70.3 s |
| JIT · fondos 100 % · semilla 1 | 4.000 | 0 / 0 | 0 | 11.860.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.1 s | 70.3 s |
| Reservar al aprobar · fondos 70 % · semilla 1 | 2.796 | 1.204 / 0 | 380 | 2.855.722.000 (70.0 % del total) | 42.1 s / 49.0 s | 0.2 s | 49.1 s |
| JIT · fondos 70 % · semilla 1 | 2.799 | 0 / 1.201 | 0 | 12.297.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 70.3 s |
| Reservar al aprobar · fondos 100 % · semilla 2 | 4.000 | 0 / 0 | 845 | 4.085.371.000 (100.0 % del total) | 60.5 s / 70.5 s | 0.1 s | 70.6 s |
| JIT · fondos 100 % · semilla 2 | 4.000 | 0 / 0 | 0 | 12.244.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 70.5 s |
| Reservar al aprobar · fondos 70 % · semilla 2 | 2.819 | 1.181 / 0 | 411 | 2.859.718.000 (70.0 % del total) | 43.6 s / 50.6 s | 0.1 s | 50.6 s |
| JIT · fondos 70 % · semilla 2 | 2.783 | 0 / 1.217 | 0 | 12.341.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 70.5 s |
| Reservar al aprobar · fondos 100 % · semilla 3 | 4.000 | 0 / 0 | 847 | 4.126.450.000 (100.0 % del total) | 58.9 s / 68.9 s | 0.2 s | 69.0 s |
| JIT · fondos 100 % · semilla 3 | 4.000 | 0 / 0 | 0 | 12.781.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 68.9 s |
| Reservar al aprobar · fondos 70 % · semilla 3 | 2.781 | 1.219 / 0 | 346 | 2.888.498.000 (70.0 % del total) | 40.4 s / 47.3 s | 0.1 s | 47.3 s |
| JIT · fondos 70 % · semilla 3 | 2.804 | 0 / 1.196 | 0 | 12.641.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 68.8 s |
| Reservar al aprobar · fondos 100 % · semilla 4 | 4.000 | 0 / 0 | 846 | 4.073.996.000 (100.0 % del total) | 61.5 s / 71.6 s | 0.1 s | 71.6 s |
| JIT · fondos 100 % · semilla 4 | 4.000 | 0 / 0 | 0 | 11.819.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 71.5 s |
| Reservar al aprobar · fondos 70 % · semilla 4 | 2.791 | 1.209 / 0 | 388 | 2.851.795.000 (70.0 % del total) | 42.5 s / 49.4 s | 0.1 s | 49.4 s |
| JIT · fondos 70 % · semilla 4 | 2.823 | 0 / 1.177 | 0 | 13.097.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 71.5 s |
| Reservar al aprobar · fondos 100 % · semilla 5 | 4.000 | 0 / 0 | 846 | 4.119.491.000 (100.0 % del total) | 59.8 s / 69.8 s | 0.1 s | 69.8 s |
| JIT · fondos 100 % · semilla 5 | 4.000 | 0 / 0 | 0 | 13.583.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 69.7 s |
| Reservar al aprobar · fondos 70 % · semilla 5 | 2.802 | 1.198 / 0 | 369 | 2.883.631.000 (70.0 % del total) | 41.5 s / 48.4 s | 0.1 s | 48.5 s |
| JIT · fondos 70 % · semilla 5 | 2.788 | 0 / 1.212 | 0 | 13.350.000 (0.3 % del total) | 0.1 s / 0.1 s | 0.0 s | 69.7 s |
