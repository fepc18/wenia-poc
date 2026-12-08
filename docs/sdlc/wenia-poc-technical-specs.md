# Technical Specification: wenia-poc (Next.js + TypeScript)

**Versión:** 2.0 · **Fecha:** 2026-12-08 · **Estado:** En revisión
**Insumos:** `wenia-poc-functional-specs.md` v2.0, `wenia-poc-ux-ui-design.md` v2.0, `disbursements-arquitectura.md` (versión final del 2026-12-07: S1–S13, ADR-002 a ADR-005, sección 12 "Prueba de concepto"), diagramas C4 y de estados.
**Estándares aplicados:** `security-rules.md`, `clean-architecture.md`, `react-standards.md` del sdlc-toolkit. La plantilla de servicio Golang se aplica en TypeScript (mismas capas, otro lenguaje).
**Cambios frente a v1.0:** ver `01-brechas-arquitectura-final.md` (B1–B13). En resumen: Provider Gateway con puerto único y cupos de envío, MySQL 8.0 en lugar de PostgreSQL, cuarentena y escaneo de archivos, outbox, `MANUAL_REVIEW`, reparto justo por empresa, Idempotency-Key en la API y cuota local cuando Redis cae.

---

## 1. Contenedores y responsabilidades

| Contenedor | Imagen | Rol en la PoC | Equivalente en el diseño (AWS) |
|---|---|---|---|
| `portal` | Next.js 16 (build standalone) | Portal de la empresa + Disbursements API | Disbursements API (Phoenix) detrás de Kong |
| `malware-scanner` | Node 22 + tsx (`workers`) | Escanea el archivo en cuarentena, lo etiqueta y lo deja pasar o lo rechaza | GuardDuty Malware Protection for S3 + EventBridge |
| `ingestor` | Node 22 + tsx (`workers`) | Lee el archivo limpio, valida filas y cobertura, inserta órdenes de pago, escribe `errores.csv` | Batch Ingestor (Broadway) |
| `dispatcher` | Node 22 + tsx (`workers`) | Reclama `READY` con reparto justo, pide cupo de envío, reserva JIT, `SENDING`, envía por el Gateway, confirma; resuelve `UNCERTAIN`; cierra lotes y corridas | Execution Dispatcher + Payment Orchestrator (Oban) en workers de EKS |
| `provider-gateway` | Node 22 + tsx (`gateway`) | Puerto único hacia los proveedores: cupos de envío, limitador, matriz de cobertura, capacidades, envío y consulta | Provider Gateway (S8, S9) |
| `transfers-traffic` | Node 22 + tsx (`workers`) | Tráfico individual hacia A por el carril prioritario del Gateway | Transfers (producto actual) |
| `accounts` | Node 22 + tsx (`sims`) | Doble de Accounts | Accounts |
| `provider-a`, `provider-b` | Node 22 + tsx (`sims`) | Dobles de proveedores | Proveedores A y B |
| `mysql` | mysql:8.0 | Corridas, lotes, órdenes de pago, eventos y outbox | Aurora MySQL 3 (compatible con MySQL 8.0) (S7) |
| `redis` | redis:8-alpine | Limitador distribuido, Idempotency-Key, resumen del tráfico individual | ElastiCache Redis |
| `s3` | rustfs/rustfs | Buckets `disbursements-quarantine` y `disbursements-results` | Amazon S3 |
| `sqs` | softwaremill/elasticmq-native | Colas `quarantine-uploaded` y `batch-clean` (cada una con DLQ) | Amazon SQS |

Una sola imagen Node sirve a los procesos TypeScript (se cambia el comando). El doble de S3 es RustFS (Apache 2.0, API S3) porque MinIO ya no publica imágenes de la edición comunitaria.

**Regla clave (S8):** ningún worker llama directo a un proveedor. Todo pasa por el Provider Gateway, que es el único dueño del cupo contractual y de la matriz de cobertura.

## 2. Estructura del repositorio (capas)

```
wenia-poc/
├── apps/portal/                    # Next.js (interfaz y API)
│   ├── app/api/...                 # route handlers (capa de interfaz)
│   ├── app/runs/[id]/...           # páginas
│   ├── components/                 # atoms (ui/), organisms
│   └── lib/                        # cliente HTTP del front, hooks de React Query
├── packages/shared/src/
│   ├── domain/                     # puro: tipos, máquina de estados, presets, CSV, proveedores
│   │                               # (capacidades + matriz de cobertura), escaneo, criterios
│   ├── application/                # casos de uso: corridas, carga, escaneo, ingesta, aprobación, métricas
│   └── infrastructure/             # mysql2, ioredis, S3, SQS, cliente del Gateway, idempotencia,
│                                   # limitador (Lua + cuota local), servidor HTTP mínimo
├── services/
│   ├── gateway/src/                # gateway.ts, server.ts, validation.ts (+ test/)
│   ├── sims/src/                   # accounts.ts, provider.ts, server.ts
│   └── workers/src/                # malware-scanner.ts, ingestor.ts, dispatcher.ts,
│                                   # transfers-traffic.ts, queue-worker.ts, main.ts
├── docker/                         # Dockerfiles, mysql/init.sql, elasticmq.conf
└── docker-compose.yml
```

Regla de dependencias: `domain` no importa nada externo; `application` depende de `domain` y recibe la infraestructura por parámetro; route handlers, Gateway y workers solo componen.

## 3. Modelo de datos (MySQL 8.0, InnoDB)

Script completo en `docker/mysql/init.sql`. Decisiones relevantes:

| Tabla | Puntos clave |
|---|---|
| `runs` | Una sola corrida activa con una columna generada `active_flag` y un índice único (MySQL no tiene índices parciales). Perfil de tiempos en `JSON`. |
| `batches` | `company` (empresa dueña del lote), `idempotency_key` con índice único `(run_id, idempotency_key)` como respaldo de la caché de Redis, `results_key` (ruta de `errores.csv`), `CHECK maker_checker (approved_by <> created_by)`. Estados: `UPLOADED` (en cuarentena), `VALIDATING`, `PENDING_APPROVAL`, `EXECUTING`, `COMPLETED`, `CANCELLED`, `FAILED` (archivo ilegible), `REJECTED` (malware). |
| `row_errors` | `row_num` (no `row_number`, que es palabra reservada en MySQL 8). |
| `instructions` | Órdenes de pago. `company`, `bank_code`, `provider`, `coverage_version` (versión de la matriz usada al enrutar), `uncertain_since` (inicio de la incertidumbre, para escalar a revisión manual), `next_check_at` (lease del ciclo de incertidumbre). Índices `ix_ready (run_id, provider, state, company, attempts, seq)` e `ix_uncertain`. En producción se particiona por mes (sin llaves foráneas, por la restricción de MySQL). |
| `instruction_events` | Registro append-only de transiciones. |
| `outbox` | `event_type`, `payload JSON`, `published_at`. Se escribe en la misma transacción que el cambio de estado. En producción un job de Oban lo publica en EventBridge; en la PoC solo se cuenta. |

**Transición de estado** (`repo.transition`): una transacción con `UPDATE ... WHERE id = ? AND state = ?` (bloqueo optimista por estado), inserta el evento y, si el estado cambió, la fila de outbox (`payment.submitted`, `payment.uncertain`, `payment.manual_review`, `payment.rejected_no_funds`, `payment.cancelled`). Si el `UPDATE` no afecta filas, se descarta (otro proceso ya la movió). Las transacciones reintentan hasta 3 veces ante `ER_LOCK_DEADLOCK` o `ER_LOCK_WAIT_TIMEOUT`.

**Reclamo con reparto justo (S11, R10):** `claimReady` lee qué empresas tienen órdenes `READY` para el proveedor y reparte el límite en round-robin; por cada empresa hace `SELECT ... FOR UPDATE SKIP LOCKED` (reintentos primero, luego `seq`) y marca las filas `QUEUED`. Así una empresa con 50.000 filas no deja esperando a otra con 500. En FIFO (E1, E2) se usa el orden global.

## 4. Máquina de estados de la orden de pago

```
PENDING_APPROVAL ──aprobar──▶ READY ──reclamar──▶ QUEUED ──cupo de envío──▶ (reserva JIT) ──▶ SENDING
       │                        │                                              │ 409
       └──cancelar──▶ CANCELLED ◀┘                                             └──▶ REJECTED_NO_FUNDS (sin reintento, S1c)
SENDING ── ACK ──▶ SUBMITTED
SENDING ── SLOT_EXPIRED ──▶ nuevo cupo (si queda tiempo de reserva) | READY (JIT: libera la reserva)
SENDING ── 503/429 ──▶ READY (JIT: libera la reserva)
SENDING ── timeout ──▶ READY (NAIVE_RETRY) | UNCERTAIN (QUERY_*)
UNCERTAIN ── proveedor idempotente: reenvío con la misma clave (UNCERTAIN → SENDING) ── ACK ──▶ SUBMITTED
UNCERTAIN ── proveedor no idempotente: consulta tras el retraso ── existe ──▶ SUBMITTED
                                                              └─ no existe ──▶ SENDING con un cupo nuevo
UNCERTAIN ── más de manualReviewAfterMs (48 h; 5 min en el perfil demo) ──▶ MANUAL_REVIEW
```

Terminales: `SUBMITTED`, `REJECTED_NO_FUNDS`, `CANCELLED`, `MANUAL_REVIEW`. `UNCERTAIN` ya no vuelve a `READY`. Al arrancar, el dispatcher pasa `QUEUED → READY` y `SENDING → UNCERTAIN` (nunca asume que no se envió).

**Decisiones por capacidades, no por nombre:** `decideAfterSend(strategy, caps, outcome, debit)` y `resolveUncertain` usan `caps.idempotent` (reenviar con la misma clave) o la consulta de estado. Ningún archivo del dispatcher compara `provider === 'A'`.

**Cupo vencido (`decideAfterSlotExpired`):** si la reserva de fondos todavía tiene más de dos veces la vida del cupo, o ya está `DEBITED`, se pide un cupo nuevo; si no, vuelve a `READY` y en JIT libera la reserva.

**`debit_state`:**
- JIT: se reserva solo si es `NONE` o `RELEASED`. Así E3 reproduce el hallazgo: tras una respuesta incierta no se vuelve a reservar y la confirmación tardía falla.
- APPROVAL: se llama a `reserve` antes de cada envío salvo que esté `DEBITED`; Accounts la recrea si venció (y cuenta el vencimiento).
- Una confirmación rechazada con 410 deja `UNFUNDED`: pago ejecutado sin débito.

## 5. Provider Gateway

### 5.1 Puerto (S8)

| Operación | HTTP (`http://provider-gateway:4010`) | Respuestas |
|---|---|---|
| `request_send_slot` | `POST /slots` `{ runId, lanes, lane: bulk\|priority, bankCode?, provider? }` | 200 `{ slot: { slotId, provider, lane, expiresAt, coverageVersion } }` · 429 `{ retryAfterMs }` si no hay token en `SLOT_MAX_WAIT_MS` · 422 `{ error: { code: SIN_COBERTURA } }` |
| `submit` | `POST /submit` `{ slotId, orderId, amount, channel }` | 200 `{ outcome: ACK \| TIMEOUT \| TRANSIENT \| RATE_LIMITED \| SLOT_EXPIRED }` |
| `get_status` | `GET /status?runId&lanes&provider&ref` | 200 `{ found }` (consume token del carril prioritario) |
| `capabilities` | `GET /capabilities` | `{ A: { idempotent: true, cancelAfterSend: true, confirmation: push, contractRps: 100 }, B: { idempotent: false, cancelAfterSend: false, confirmation: poll, contractRps: 25 } }` |
| — | `GET /coverage`, `GET /metrics`, `POST /admin/reset`, `GET /health` | Matriz vigente, métricas (`slotsGranted`, `slotsExpired`, `submits`, `statusQueries`, `fallbackGrants`, `redisAvailable`) |

Un cupo de envío vive `SLOT_TTL_MS` (5 s), es de un solo uso y está atado a un proveedor. `submit` con un cupo vencido o ya usado devuelve `SLOT_EXPIRED` sin llamar al proveedor. `cancel` existe en las capacidades (`cancelAfterSend`) pero la PoC no lo expone: la cancelación del portal solo aplica antes del envío.

### 5.2 Matriz de cobertura (S9)

`COVERAGE_MATRIX` versionada (`cov-2026-12-07`) en `domain/providers.ts`: bancos que cubre cada proveedor y orden de preferencia (A si cubre, si no B). Bancos ficticios: A cubre 0001, 0002, 0007, 0013, 0019; B cubre 0051, 0052, 0060. El Ingestor la lee del Gateway (`GET /coverage`) y guarda la versión en cada orden. Un banco sin proveedor produce el error por fila `SIN_COBERTURA: ningún proveedor cubre el banco X`.

### 5.3 Limitador (Redis + Lua)

Token bucket por proveedor con dos claves: `tb:{run}:{p}:global` y `tb:{run}:{p}:bulk`. El script usa `TIME` de Redis (un solo reloj para todas las réplicas).

| Parámetro | A | B | Motivo |
|---|---:|---:|---|
| Cupo contractual | 100 | 25 | Caso (desde `CAPABILITIES`) |
| Tasa global de recarga (tokens/s) | 85 | 20 | ≤ 90 % del contrato (chequeo automático del pipeline) |
| Capacidad (ráfaga) | 5 | 2 | En cualquier ventana de 1 s se emiten como máximo capacidad + tasa |
| Tasa del subcupo masivo (PRIORITY) | 70 | 20 | 70 % de A, 80 % de B |
| Reserva prioritaria (PRIORITY) | 3 | 1 | El masivo solo toma token si quedan más de esta cantidad |

**Por qué la reserva da prioridad:** cuando ambos carriles tienen demanda, el masivo baja el bucket hasta la reserva y desde ahí solo el prioritario puede consumir. En FIFO no hay reserva ni subcupo.

**Redis caído (cuota local por pod):** si Redis no responde, cada réplica del Gateway usa un `LocalLimiter` en memoria con `localFallbackParams(provider, lanes, GATEWAY_MAX_REPLICAS)`: capacidad `max(1, ⌊cap/n⌋)`, tasa `min(tasa/n, 0,9·contrato/n − capacidad)`, subcupo `min(masivo/n, tasa)`, reserva `min(reserva, capacidad − 1)`. Con n réplicas la suma nunca supera el contrato. Cada concesión se cuenta en `fallbackGrants`.

## 6. Contratos HTTP de los dobles

### Accounts (`http://accounts:4001`)

| Método y ruta | Cuerpo | Respuestas |
|---|---|---|
| `POST /admin/reset` | `{ balance, ttlMs }` | 204 |
| `POST /reserve` | `{ ref, amount }` | 200 `{ status: RESERVED \| ALREADY_RESERVED }` · 409 `INSUFFICIENT_FUNDS` |
| `POST /reserve-batch` | `{ items: [{ ref, amount }] }` | 200 `{ reserved: string[], rejected: string[] }` |
| `POST /confirm` | `{ ref }` | 200 `{ status: DEBITED \| ALREADY_DEBITED }` · 410 `RESERVATION_EXPIRED` |
| `POST /release` | `{ ref }` | 200 |
| `GET /metrics` | — | `{ balance, held, available, debitedTotal, activeReservations, expired, debits, confirmExpired, rejectedNoFunds, minAvailable, maxHeld, ttlMs }` |

### Proveedor (`http://provider-a:4002`, `http://provider-b:4003`), solo lo llama el Gateway

| Método y ruta | Detalle | Respuestas |
|---|---|---|
| `POST /admin/reset` | `{ seed, statusLagMs }` | 204 |
| `POST /payments` | `{ client_ref, amount, channel }`, cabecera `Idempotency-Key` (A la respeta, B la ignora) | 201 · 200 si A ya conocía la clave · 503 transitorio (2 %) · respuesta retenida 4 s tras crear (3 %; el cliente corta a 1,5 s) · 429 si se supera el cupo |
| `GET /payments?client_ref=` | Consulta de estado | 200 si existe y, en B, si ya pasó el retraso; si no, 404 |
| `GET /metrics` | — | `{ name, limit, calls, creates, queries, rejected429, transient, lost, payments, duplicates, maxRps, series }` |

Latencia simulada uniforme entre 20 y 80 ms. Generador pseudoaleatorio con semilla (mulberry32) por corrida.

## 7. API del portal (route handlers, Node runtime)

| Método y ruta | Uso | Errores |
|---|---|---|
| `GET /api/runs` · `POST /api/runs` | Listar y crear corrida (reinicia dobles, Gateway y limitador) | 409 si ya hay una corrida activa; 400 validación |
| `GET /api/runs/:id` | Corrida y lotes | 404 |
| `POST /api/runs/:id/finish` | Cerrar corrida y guardar el snapshot | 409 |
| `GET /api/runs/:id/metrics` | Métricas en vivo o snapshot (incluye Gateway, outbox y avance por empresa) | 404 |
| `GET /api/runs/:id/export` | JSON descargable (incluye `revision_manual` y `cupos_de_envio_vencidos`) | 404 |
| `POST /api/runs/:id/batches` | `multipart/form-data` con `file` y `company`, o JSON `{ generate: { count, rows, invalidRows, eicar } }`. Cabecera `Idempotency-Key` | 400, 409 (clave en uso), 413 (> 10 MB) |
| `GET /api/batches/:id` | Resumen, errores (primeros 200), conteos por estado y proveedor, `errorsFileAvailable` | 404 |
| `GET /api/batches/:id/errors-file` | Descarga `errores.csv` del bucket de resultados | 404 |
| `POST /api/batches/:id/approve` | Maker-checker y paso a `READY` (o reserva al aprobar); evento `batch.approved` | 403, 409 |
| `POST /api/batches/:id/cancel` | Cancela `PENDING_APPROVAL` y `READY` | 409 |
| `GET /api/health` | MySQL, Redis, ambos buckets, ambas colas, Provider Gateway y dobles | 503 si alguno falla |

**Idempotency-Key:** las operaciones que crean lotes aceptan la cabecera (8 a 128 caracteres `[A-Za-z0-9_-]`). La primera petición hace `SET NX` en Redis (24 h); una repetición devuelve el mismo resultado; si Redis no está, el índice único `ux_batches_idem` impide el duplicado. El portal manda una clave nueva por cada clic.

El usuario simulado viaja en `X-Demo-User` (`ana`, `luis`, `carla`); el servidor lo valida contra esa lista. Errores con forma `{ error: { code, message } }`, sin trazas internas.

## 8. Workers

**malware-scanner (S10):** consume `quarantine-uploaded`; descarga el objeto del bucket de cuarentena y lo revisa (firma EICAR y texto UTF-8 plano). Etiqueta el objeto con `GuardDutyMalwareScanStatus = NO_THREATS_FOUND | THREATS_FOUND`. Con amenaza: lote `REJECTED`, evento `batch.rejected` y alerta en el log. Limpio: mensaje a `batch-clean` (el lote sigue en `UPLOADED` hasta que el Ingestor lo toma y lo pasa a `VALIDATING`).

**Ingestor:** consume `batch-clean` con espera larga de 10 s. Antes de leer, exige la etiqueta limpia (si no está, no procesa). Valida cada fila y la cobertura con la matriz del Gateway; inserta las válidas en bloques de 1.000 (`INSERT ... VALUES ?`); escribe `errores.csv` en el bucket de resultados y, en una transacción, el resumen del lote, `PENDING_APPROVAL` y el evento `batch.validated`. Si falla, el mensaje vuelve a la cola y tras 3 recepciones va a la DLQ.

**Dispatcher:** por proveedor, un *fetcher* reclama `READY` con reparto justo hacia un buffer, y N workers (A: 48, B: 16) ejecutan: cupo de envío → reserva → `SENDING` → `submit` → decisión por capacidades. Las capacidades se leen del Gateway al iniciar cada corrida. Un ciclo de incertidumbre reclama `UNCERTAIN` vencidos (moviendo `next_check_at` como lease) y escala a `MANUAL_REVIEW` las que superan el umbral. Cada 2 s cierra lotes sin pendientes y, si la corrida no tiene lotes abiertos ni órdenes pendientes, guarda el snapshot y la marca `FINISHED`.

**transfers-traffic:** mientras la corrida esté activa, genera llegadas por segundo, pide cupo del carril prioritario de A al Gateway, registra la espera y envía con `channel = individual`. Publica `{ count, p50, p95, max }` en Redis.

## 9. Frontend

- App Router; páginas como Server Components que montan componentes cliente para polling.
- React Query con `refetchInterval` de 1 s mientras la corrida esté `ACTIVE`.
- Tailwind CSS 4 con tokens en `globals.css`; componentes base en `components/ui`.
- Sin estado global de cliente: el usuario simulado se guarda en `localStorage`.
- `next.config`: `serverExternalPackages: ['mysql2', 'ioredis']`.

## 10. Variables de entorno

| Variable | Ejemplo | Uso |
|---|---|---|
| `DATABASE_URL` | `mysql://poc:poc@mysql:3306/poc` | MySQL |
| `DB_POOL_SIZE` | `10` (dispatcher: `30`) | Pool de conexiones |
| `REDIS_URL` | `redis://redis:6379` | Limitador, idempotencia |
| `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | `http://s3:9000` | Doble de S3 |
| `S3_QUARANTINE_BUCKET`, `S3_RESULTS_BUCKET` | `disbursements-quarantine`, `disbursements-results` | Buckets |
| `S3_REGION` | `us-east-1` | RustFS solo acepta esta región |
| `AWS_REGION` | `us-east-2` | Región del diseño (S13) |
| `SQS_ENDPOINT`, `SQS_SCAN_QUEUE`, `SQS_QUEUE` | `http://sqs:9324`, `quarantine-uploaded`, `batch-clean` | Colas |
| `GATEWAY_URL` | `http://provider-gateway:4010` | Provider Gateway |
| `SLOT_TTL_MS`, `SLOT_MAX_WAIT_MS` | `5000`, `2000` | Vida del cupo y espera máxima |
| `GATEWAY_MAX_REPLICAS` | `2` | Divisor de la cuota local sin Redis |
| `ACCOUNTS_URL`, `PROVIDER_A_URL`, `PROVIDER_B_URL` | `http://accounts:4001` | Dobles |
| `PROVIDER_TIMEOUT_MS` | `1500` | Timeout de llamada |
| `DISPATCHER_WORKERS_A`, `DISPATCHER_WORKERS_B` | `48`, `16` | Concurrencia |

Todas con valores solo locales en `.env.example`; no hay secretos reales.

## 11. Security Checklist (paso 5.5 del toolkit)

| Control | Estado en la PoC |
|---|---|
| Autenticación JWT | ✗ Desviación aceptada: usuario simulado por cabecera, declarado en la interfaz |
| Validación de entrada | ✓ Validación en cada route handler, en el Gateway y en cada fila del CSV; límites de tamaño y filas |
| Archivos maliciosos | ✓ Cuarentena + escaneo antes de leer; el Ingestor exige la etiqueta limpia (S10) |
| Inyección | ✓ Consultas parametrizadas (`mysql2`, `?`), sin SQL concatenado |
| Idempotencia | ✓ Idempotency-Key en Redis + índice único |
| Secretos | ✓ Solo variables de entorno, valores locales |
| CORS | ✓ Sin CORS: el front y la API comparten origen |
| Rate limiting de la API | ✗ No aplica a un entorno local de un solo usuario (en AWS lo hace Kong) |
| Errores | ✓ Mensajes genéricos con código; detalle solo en logs |
| Logs | ✓ JSON estructurado sin datos de beneficiarios |

## 12. Desempeño

- `ix_ready` (incluye `company`) para el reclamo justo e `ix_uncertain` para el ciclo de incertidumbre.
- Métricas con consultas agregadas `GROUP BY provider, state` y `GROUP BY company` por corrida.
- Pool de MySQL de 30 conexiones en el dispatcher y 10 en el resto.
- Medido en la corrida E4 demo (2 lotes × 5.000 filas, tráfico individual activo): A máx. 87 rps, B máx. 21 rps, 0 respuestas 429, espera individual p95 < 1 s, 0 cupos vencidos, avance parejo entre EMP-1 y EMP-2.
