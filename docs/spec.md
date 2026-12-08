# Spec de la PoC: reservar al aprobar vs. reservar justo a tiempo

**Versión:** 1.0 · **Fecha:** 2026-12-08 · **Autor:** Felipe Pabón
**Origen:** sección 12 (*Prueba de concepto*) de `disbursements-arquitectura.md`, riesgo R1 y supuestos S1 y S2. La PoC anterior, que además recorría el Provider Gateway, la cuarentena, el outbox y la incertidumbre con los proveedores, quedó en la rama `poc-arquitectura-final`.

## 1. Hipótesis

### ¿Reservar los fondos justo antes de enviar cada pago (JIT), en lugar de reservar todo el lote al aprobarlo, garantiza que la reserva siga vigente al enviar y que cada pago enviado quede debitado de la cuenta de la empresa?

Con el cupo fijo de los proveedores (A 100 rps, B 25 rps), enviar un lote grande tarda más que la vida de una reserva en Accounts (15 min). Por eso:

> **Reservar cada orden justo antes de enviarla (JIT), con el cupo del proveedor ya obtenido, cumple los criterios de integridad de fondos. Reservar todo el lote al aprobar no los cumple, porque las reservas vencen antes de que la orden llegue a enviarse.**

Una sola variable cambia entre corridas: la estrategia de fondos. Todo lo demás se comporta como en una ejecución normal.

## 2. Alcance

| Dentro | Fuera |
|---|---|
| Dos estrategias de fondos: `APPROVAL` y `JIT` | Portal, maker-checker, carga y validación de archivos |
| Doble de Accounts con reservas idempotentes, TTL, confirmación y liberación (contrato S2) | Risk, Customers, Notifications, auditoría |
| Dobles de los proveedores A y B sanos: cupo con 429, latencia de 20 a 80 ms | Errores transitorios, respuestas perdidas, idempotencia de B, consultas de estado |
| Limitador global (token bucket en Redis con Lua) con 10 % de margen | Carriles de prioridad y tráfico individual de Transfers |
| Rechazo inmediato sin fondos, sin reintento (S1, opción c) | Base de datos y outbox: el estado de las órdenes vive en memoria del motor |
| Fondos al 100 % y al 70 % del total de los lotes | Varias empresas y reparto justo |

## 3. Escenario

1. Se generan 2 lotes con la misma semilla para ambas estrategias: 65 % de las órdenes hacia bancos de A y 35 % hacia bancos de B, montos entre 50.000 y 2.000.000 COP.
2. La empresa tiene un saldo igual al 100 % o al 70 % del total de los lotes.
3. Los dos lotes se aprueban a la vez (pico de quincena).
4. El motor envía las órdenes por proveedor, con 24 envíos concurrentes hacia A y 8 hacia B. Cada envío espera un token del limitador global: 85 por segundo para A y 20 para B, con ráfaga máxima de 5 y 2.
5. La corrida termina cuando todas las órdenes quedan `SUBMITTED` o `REJECTED_NO_FUNDS`.

| Perfil | Lotes × filas | TTL de la reserva | Envío de B al ritmo del cupo | Duración por corrida |
|---|---|---|---|---|
| `rapido` (por defecto) | 2 × 2.000 | 30 s | ~70 s | ~70 s |
| `completo` (caso real) | 2 × 50.000 | 15 min | ~29 min | ~30 min |

Ambos perfiles cumplen la condición que importa: el envío de un lote al ritmo del cupo dura más que el TTL.

### Flujo por estrategia

**APPROVAL**
1. Al aprobar, `reserve-batch` reserva todas las órdenes en orden. Las que no alcanzan quedan `REJECTED_NO_FUNDS`.
2. Para cada orden se toma un token del limitador.
3. Se llama a `reserve(ref)`. Si la reserva sigue viva, Accounts responde `ALREADY_RESERVED`. Si venció, la recrea y cuenta el vencimiento.
4. Se envía el pago al proveedor y se confirma el débito con `confirm(ref)`.

**JIT**
1. Para cada orden se toma un token del limitador.
2. Se llama a `reserve(ref)`. Si responde 409, la orden queda `REJECTED_NO_FUNDS` sin llamar al proveedor y sin reintento.
3. Se envía el pago al proveedor y se confirma el débito con `confirm(ref)`.

## 4. Criterios de éxito

Se evalúan en cada corrida. La hipótesis se confirma si **JIT cumple los 6 criterios con fondos al 100 % y al 70 %**, y si **APPROVAL deja vencer reservas en el mismo escenario**. La segunda condición demuestra que el escenario sí reproduce el problema.

| # | Criterio | Umbral | Fuente |
|---|---|---|---|
| 1 | Reservas vencidas antes de debitar | 0 | Contador de vencimientos de Accounts |
| 2 | Pagos ejecutados sin débito | 0 | Confirmaciones que llegan con la reserva ya vencida |
| 3 | Debitado ≤ saldo inicial y disponible nunca negativo | sí | Accounts |
| 4 | rps máximo hacia A / B y respuestas 429 | ≤ 100 / ≤ 25 y 0 | Cada proveedor cuenta sus llamadas por segundo |
| 5 | Todas las órdenes resueltas, sin pagos duplicados | todas, 0 | Motor y proveedores |
| 6 | Sin fondos: `REJECTED_NO_FUNDS` inmediato y sin reintento | 0 reintentos; con fondos al 70 %, más de 0 rechazadas | Motor |

**Indicadores complementarios (no son criterios):**
- Dinero retenido máximo en reservas, como porcentaje del total.
- Reservas recreadas al enviar.
- Tiempo entre la primera reserva y el débito (p95 y máximo).
- Tiempo al primer pago y duración total.

## 5. Diseño

```
src/
├── domain/       # puro: tipos, perfiles, carga con semilla, token bucket, criterios y veredicto
├── sims/         # dobles de Accounts y proveedores (lógica en memoria + servidor HTTP)
├── limiter.ts    # token bucket en Redis (Lua, reloj de Redis) o en memoria
├── clients.ts    # clientes HTTP de los dobles
├── engine.ts     # aprobación y envío según la estrategia
├── report.ts     # resumen en consola y en Markdown
├── run.ts        # CLI: matriz estrategia × fondos × semilla
└── web/          # interfaz: lanzar la matriz, avance en vivo, gráficas, criterios y veredicto
```

- Los dobles corren como procesos HTTP propios con `docker compose`. Sin Docker, `run.ts` los arranca en el mismo proceso.
- El limitador usa el token bucket en Redis cuando existe `REDIS_URL`, que es el mismo algoritmo del diseño. Sin esa variable, usa la versión en memoria.
- Las corridas son secuenciales para que no compitan por el cupo.
- Cada corrida reinicia Accounts, los proveedores y el limitador.

**Contrato de Accounts:**

| Operación | Respuesta |
|---|---|
| `POST /reserve {ref, amount}` | 200 `RESERVED`, `ALREADY_RESERVED` o `ALREADY_DEBITED`; 409 `INSUFFICIENT_FUNDS` |
| `POST /reserve-batch {items}` | `{reserved, rejected}` |
| `POST /confirm {ref}` | 200 `DEBITED` o `ALREADY_DEBITED`; 410 `RESERVATION_EXPIRED` |
| `POST /release {ref}` | 200 |
| `GET /metrics` | Métricas de la corrida |

Las reservas vencen por TTL con un barrido cada 250 ms y también al consultar.

**Proveedor:**

| Operación | Respuesta |
|---|---|
| `POST /payments {client_ref, amount}` | 201, o 429 si se supera el cupo en el segundo actual |
| `GET /metrics` | `calls`, `payments`, `duplicates`, `rejected429`, `maxRps` |

## 6. Pruebas

`npm test` corre 22 pruebas en total:

**Unitarias**
- Carga determinista con 65 % ± 3 % de órdenes hacia A.
- Accounts: reserva idempotente, sin sobrecompromiso, vencimiento, recreación, pago sin débito y liberación.
- Proveedor: 429 por encima del cupo, pico de rps y duplicados.
- Token bucket: nunca concede más de tasa + capacidad por segundo y sostiene la tasa.
- Criterios y veredicto.

**Integración**
- El motor con los dobles por HTTP en el perfil `prueba`.
- JIT cumple los criterios con fondos al 100 % y al 70 %.
- APPROVAL deja vencer reservas.
