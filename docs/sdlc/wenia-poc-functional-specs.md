# Functional Specification: Ejecución de lotes con reserva JIT (wenia-poc)

**Versión:** 2.0 · **Fecha:** 2026-12-08 · **Estado:** En revisión
**Insumos:** `wenia-poc-prd.md` v2.0, `disbursements-arquitectura.md` versión final (sección 12 "Prueba de concepto", §9 Provider Gateway, A.4, A.5, A.6, supuestos S1–S13), `01-brechas-arquitectura-final.md`

---

## 1. Overview

| Campo | Valor |
|---|---|
| Feature | Carga con cuarentena, aprobación y ejecución de lotes por el Provider Gateway, con limitador global, reserva JIT, reparto justo por empresa y manejo de incertidumbre |
| Personas | Ana (preparadora), Luis (aprobador), Felipe (evaluador) |
| Prioridad | P0 |
| Impacto | Produce la evidencia para confirmar o refutar la hipótesis de la sección 12 |

La unidad de experimento es la **corrida**: una configuración (E1–E4 o personalizada), un saldo inicial, un perfil de tiempo y un perfil de tráfico individual. Los lotes pertenecen a una corrida y las métricas se calculan por corrida.

### Configuraciones predefinidas

| Id | Fondos | Carriles | Respuesta incierta |
|---|---|---|---|
| E1 | `APPROVAL` (reserva al aprobar) | `FIFO` (sin reserva prioritaria ni tope masivo) | `NAIVE_RETRY` |
| E2 | `JIT` | `FIFO` | `NAIVE_RETRY` |
| E3 | `JIT` | `PRIORITY` (masivo ≤ 70 % de A y ≤ 80 % de B) | `QUERY_NO_HOLD` |
| E4 | `JIT` | `PRIORITY` | `QUERY_HOLD_DEBIT` (diseño propuesto) |

### Perfiles de tiempo

| Parámetro | Demo (por defecto) | Completo (sección 12) |
|---|---|---|
| Lotes × filas | 2 × 5.000 | 2 × 50.000 |
| TTL de reserva en Accounts | 60 s | 900 s |
| Retraso de estado de B | 120 s | 1.800 s |
| Pico individual | 80 rps durante 60 s, desde t = 30 s | 80 rps durante 600 s, desde t = 300 s |
| Paso a revisión manual de un incierto | 5 min | 48 h |
| Duración aproximada | 4 a 6 min | 30 a 60 min |

Ambos perfiles conservan **retraso de B > TTL**, que es la condición que hace fallar a E3. Los cupos de 100 y 25 rps no se escalan.

---

## 2. User Flow Diagrams

### Flujo principal: lote en E4 con fondos suficientes

```plantuml
@startuml
actor Ana
actor Luis
participant Portal
participant "RustFS (S3)" as S3
participant "ElasticMQ (SQS)" as Q
participant "malware-scanner\n(doble de GuardDuty)" as SC
participant Ingestor
database "MySQL 8.0" as DB
participant Dispatcher
participant "Provider Gateway" as GW
participant Accounts
participant "Proveedor A/B" as P

Ana -> Portal: Generar o subir CSV (empresa, Idempotency-Key)
Portal -> S3: PutObject(cuarentena/{id}.csv)
Portal -> DB: batch UPLOADED
Portal -> Q: SendMessage quarantine-uploaded
Q -> SC: ReceiveMessage
SC -> S3: GetObject + etiqueta GuardDutyMalwareScanStatus
alt NO_THREATS_FOUND
  SC -> Q: SendMessage batch-clean
else THREATS_FOUND
  SC -> DB: batch REJECTED + outbox batch.rejected
end
Q -> Ingestor: ReceiveMessage batch-clean
Ingestor -> S3: exige etiqueta limpia; GetObject
Ingestor -> GW: GET /coverage (matriz versionada)
Ingestor -> DB: órdenes en bloques de 1.000 (PENDING_APPROVAL), row_errors
Ingestor -> S3: errores.csv en el bucket de resultados
Ingestor -> DB: batch PENDING_APPROVAL + resumen + outbox batch.validated
Luis -> Portal: Aprobar
Portal -> DB: aprobador ≠ preparador; órdenes READY + outbox batch.approved
loop por cada orden READY
  Dispatcher -> DB: reclamar READY por empresa en round-robin (SKIP LOCKED)
  Dispatcher -> GW: request_send_slot(masivo, proveedor)
  GW --> Dispatcher: cupo de envío (vence en ~5 s)
  Dispatcher -> Accounts: reserve(ref, monto)
  Dispatcher -> DB: SENDING
  Dispatcher -> GW: submit(cupo, orden)
  GW -> P: POST /payments (Idempotency-Key = ref)
  P --> GW: 201
  GW --> Dispatcher: ACK
  Dispatcher -> Accounts: confirm(ref)
  Dispatcher -> DB: SUBMITTED + outbox payment.submitted
end
@enduml
```

### Caso borde 1: sin fondos (JIT)

```plantuml
@startuml
participant Dispatcher
participant "Provider Gateway" as GW
participant Accounts
database "MySQL 8.0" as DB
Dispatcher -> GW: request_send_slot
GW --> Dispatcher: cupo
Dispatcher -> Accounts: reserve(ref, monto)
Accounts --> Dispatcher: 409 INSUFFICIENT_FUNDS
Dispatcher -> DB: REJECTED_NO_FUNDS (sin reintento) + outbox
note right: El cupo no se usa y vence solo.\nNo se llama al proveedor.
@enduml
```

### Caso borde 2: respuesta perdida en un proveedor no idempotente (B) con E4

```plantuml
@startuml
participant Dispatcher
participant Accounts
participant "Provider Gateway" as GW
participant "Proveedor B" as B
database "MySQL 8.0" as DB
Dispatcher -> GW: submit(cupo, orden)
GW -> B: POST /payments
B -> B: crea el pago
B --> GW: (sin respuesta)
GW --> Dispatcher: TIMEOUT
Dispatcher -> Accounts: confirm(ref)  // retener el débito
Dispatcher -> DB: UNCERTAIN, uncertain_since, next_check_at = ahora + retraso de B
... retraso de estado de B ...
Dispatcher -> GW: get_status(B, ref) (carril prioritario)
alt el pago existe
  Dispatcher -> DB: SUBMITTED
else no existe
  Dispatcher -> DB: SENDING
  Dispatcher -> GW: request_send_slot + submit con la misma referencia, sin nueva reserva
else sin evidencia después de 48 h (5 min en demo)
  Dispatcher -> DB: MANUAL_REVIEW + outbox payment.manual_review
end
@enduml
```

Con un proveedor idempotente (A) no se consulta: se reenvía con la misma clave (`UNCERTAIN → SENDING`) y el proveedor devuelve el pago existente. La rama se elige con `capabilities.idempotent`.

### Caso borde 2b: cupo de envío vencido

```plantuml
@startuml
participant Dispatcher
participant "Provider Gateway" as GW
participant Accounts
database "MySQL 8.0" as DB
Dispatcher -> GW: request_send_slot
GW --> Dispatcher: cupo (expira en 5 s)
Dispatcher -> Accounts: reserve(ref)
... el envío se demora más que la vida del cupo ...
Dispatcher -> GW: submit(cupo vencido)
GW --> Dispatcher: SLOT_EXPIRED (no llama al proveedor)
alt la reserva tiene más de 2 × vida del cupo por delante
  Dispatcher -> GW: request_send_slot (nuevo cupo) y submit
else
  Dispatcher -> Accounts: release(ref) (JIT)
  Dispatcher -> DB: SENDING → READY
end
@enduml
```

### Caso borde 3: la misma situación en E3 (sin retener débito)

```plantuml
@startuml
participant Dispatcher
participant Accounts
participant "Proveedor B" as B
Dispatcher -> B: POST /payments vía Gateway (timeout, el pago sí se creó)
note over Accounts: la reserva sigue viva\nTTL < retraso de B
... TTL vence: Accounts libera la reserva ...
Dispatcher -> B: get_status vía Gateway (después del retraso)
B --> Dispatcher: existe
Dispatcher -> Accounts: confirm(ref)
Accounts --> Dispatcher: 410 RESERVATION_EXPIRED
note right: pago ejecutado sin débito
@enduml
```

### Caso borde 4: reserva al aprobar (E1)

```plantuml
@startuml
actor Luis
participant Portal
participant Accounts
participant Dispatcher
Luis -> Portal: Aprobar lote
Portal -> Accounts: reserve-batch(todas las referencias)
note right: lo que no alcanza → REJECTED_NO_FUNDS
... el envío tarda más que el TTL ...
Accounts -> Accounts: vencen reservas (contador de vencidas)
Dispatcher -> Accounts: reserve(ref) de nuevo antes de enviar
@enduml
```

### Caso borde 5: timeout en E1/E2 (reintento a ciegas)
El dispatcher trata el timeout como error, libera la reserva (en JIT) y vuelve a poner la orden en `READY`. En A no se duplica gracias a la clave de idempotencia; en B se crea un segundo pago (duplicado).

---

## 3. Detailed User Stories

Las historias son las del PRD (HU-1.1 a HU-4.1). Esta spec agrega dos historias técnicas:

- **HU-T1:** Como Felipe quiero crear una corrida eligiendo E1–E4, saldo en porcentaje del total y perfil de tiempo, para repetir experimentos comparables.
- **HU-T2:** Como Felipe quiero reiniciar los dobles (proveedores, Accounts, Gateway y limitador) al crear una corrida, para que las métricas no se mezclen.

---

## 4. Acceptance Criteria (Gherkin)

```gherkin
Feature: Ejecución de lotes de Disbursements en la PoC

  Background:
    Given una corrida con configuración "E4" y perfil "demo"
    And la empresa tiene saldo para el 100 % de los lotes

  Scenario: Ingesta con filas inválidas
    Given un CSV de 5.000 filas con 20 filas sin monto y 5 referencias repetidas
    When Ana lo carga
    Then el lote queda en "PENDING_APPROVAL"
    And el resumen muestra 4.975 válidas y 25 inválidas con su motivo

  Scenario: Maker-checker
    Given un lote preparado por "ana"
    When "ana" intenta aprobarlo
    Then la API responde 403 "El aprobador debe ser distinto del preparador"
    When "luis" lo aprueba
    Then las órdenes válidas quedan en "READY"
    And Accounts no registra ninguna reserva

  Scenario: Envío JIT respetando el cupo
    When se aprueban 2 lotes de 5.000 filas
    Then el proveedor A nunca registra más de 100 llamadas en un segundo
    And el proveedor B nunca registra más de 25 llamadas en un segundo
    And ningún proveedor responde 429

  Scenario: Integridad en E4
    When termina la corrida
    Then las reservas vencidas son 0
    And los pagos duplicados en el proveedor son 0
    And los pagos ejecutados sin débito son 0

  Scenario: Fondos al 70 %
    Given la empresa tiene saldo para el 70 % de los lotes
    When termina la corrida
    Then el monto debitado es menor o igual al saldo inicial
    And el saldo disponible nunca fue negativo
    And el 30 % restante de órdenes queda en "REJECTED_NO_FUNDS"
    And ninguna orden "REJECTED_NO_FUNDS" se reintentó

  Scenario: Tráfico individual durante el pico
    Given el perfil individual de 5 rps con pico de 80 rps
    When el pico coincide con el envío masivo
    Then la espera p95 del individual por cupo de envío es menor o igual a 1 s

  Scenario Outline: Comparación de configuraciones
    Given una corrida con configuración "<cfg>"
    When termina la corrida
    Then "<metrica>" es "<esperado>"

    Examples:
      | cfg | metrica                 | esperado |
      | E1  | reservas vencidas       | > 0      |
      | E2  | duplicados en B         | > 0      |
      | E3  | pagos sin débito        | > 0      |
      | E4  | pagos sin débito        | 0        |

  Scenario: Cancelación antes de enviar
    Given un lote aprobado con órdenes en "READY"
    When Ana cancela el lote
    Then las órdenes en "READY" pasan a "CANCELLED"
    And las que ya estaban en "SENDING" o después no cambian

  Scenario: Archivo con malware
    Given un CSV con la firma de prueba EICAR
    When Ana lo carga
    Then el objeto queda etiquetado "THREATS_FOUND"
    And el lote queda en "REJECTED" sin filas ingresadas
    And el Ingestor nunca lee el archivo

  Scenario: Banco sin cobertura
    Given un CSV con 3 filas cuyo bank_code no cubre ningún proveedor
    When Ana lo carga
    Then esas filas son inválidas con motivo "SIN_COBERTURA"
    And errores.csv se puede descargar desde el portal

  Scenario: Carga idempotente
    When el portal repite la creación del lote con la misma Idempotency-Key
    Then la API devuelve el mismo lote y no crea otro

  Scenario: Ningún worker llama al proveedor
    When termina la corrida
    Then todas las llamadas a A y B pasaron por el Provider Gateway
    And el Gateway informa 0 cupos de envío vencidos o, si los hubo, ninguno llegó al proveedor

  Scenario: Reparto justo entre empresas
    Given dos lotes del mismo tamaño de EMP-1 y EMP-2 aprobados a la vez
    When avanza la ejecución
    Then la diferencia de órdenes resueltas entre ambas empresas se mantiene pequeña durante todo el envío

  Scenario: Incierto sin evidencia
    Given una orden UNCERTAIN que no se puede confirmar
    When supera el umbral de revisión manual del perfil
    Then pasa a "MANUAL_REVIEW" y deja de consultarse
```

Los valores esperados de E1–E3 son predicciones de la simulación en Python, no requisitos: si no se reproducen, es un hallazgo de la PoC.

---

## 5. UI Wireframes

### Pantalla 1: Corridas (inicio)

```
┌──────────────────────────────────────────────────────────────────┐
│ Wenia · Disbursements PoC         Usuario: [ana ▼]   ● Entorno simulado │
├──────────────────────────────────────────────────────────────────┤
│ Nueva corrida                                                     │
│  Configuración  (•) E4 propuesto  ( ) E3  ( ) E2  ( ) E1  ( ) Personalizada │
│  Perfil de tiempo [Demo ▼]   Saldo [100 %] del total de lotes     │
│  Tráfico individual [x] base 5 rps, pico 80 rps                   │
│                                           [Crear corrida]         │
│ ──────────────────────────────────────────────────────────────── │
│ Corridas                                                           │
│  #  Config  Perfil  Saldo  Estado      Criterios    Creada         │
│  3  E4      demo    70 %   FINISHED    6/6 ✓        13:42          │
│  2  E3      demo    100 %  FINISHED    4/6 ✗        13:30          │
└──────────────────────────────────────────────────────────────────┘
```

### Pantalla 2: Detalle de corrida

```
┌──────────────────────────────────────────────────────────────────┐
│ Corrida 3 · E4 · demo · saldo 70 %          [Exportar JSON]       │
├──────────────────────────────────────────────────────────────────┤
│ Lotes      [Generar lotes] [Lote con malware de prueba] [Empresa ▼] [Subir CSV] │
│  Lote  Empresa  Preparó  Filas  Válidas  Monto     Estado            Acción │
│  L-1   EMP-1    ana      5.000  4.975    $497.500  PENDING_APPROVAL  [Aprobar] │
│  L-2   EMP-2    ana      5.000  5.000    $500.000  EXECUTING         [Cancelar] │
│  L-3   EMP-1    ana      —      —        —         REJECTED (malware)        │
│ ──────────────────────────────────────────────────────────────── │
│ rps hacia A  ▁▃▅▇▇▇▇▇▇▇▇▅▃   límite 100 ─ ─                       │
│ rps hacia B  ▁▂▃▃▃▃▃▃▃▃▃▃▃   límite 25  ─ ─                       │
│ Avance  READY 2.100 · SENDING 12 · SUBMITTED 6.900 · UNCERTAIN 40 · SIN FONDOS 0 · REVISIÓN MANUAL 0 │
│ Accounts  saldo $350.000 · reservado $1.200 · debitado $650.000   │
│ Gateway  cupos 9.050 · vencidos 0 · limitador Redis · outbox 9.120 │
│ Por empresa  EMP-1 3.480/5.000 · EMP-2 3.470/5.000                │
│ ──────────────────────────────────────────────────────────────── │
│ Criterios (sección 12)                 Valor     Umbral   Estado  │
│  Reservas vencidas                     0         0        ✓       │
│  Duplicados en proveedor               0         0        ✓       │
│  Pagos sin débito                      0         0        ✓       │
│  rps máx A / B                         100 / 25  ≤100/≤25 ✓       │
│  Espera individual p95                 0,04 s    ≤ 1 s    ✓       │
│  Fondos: debitado ≤ saldo inicial      sí        sí       ✓       │
└──────────────────────────────────────────────────────────────────┘
```

### Pantalla 3: Detalle de lote

```
┌──────────────────────────────────────────────────────────────────┐
│ Lote L-1 · EMP-1 · corrida 3 · PENDING_APPROVAL                   │
│ Resumen: 5.000 filas · 4.975 válidas · 25 inválidas · $497.500    │
│ ⚠ El monto supera el saldo disponible ($350.000). Se ejecutará    │
│   lo que alcance; el resto quedará REJECTED_NO_FUNDS.             │
│ Filas inválidas                                                    │
│  Fila  Motivo                                                      │
│  14    amount: debe ser un entero positivo                         │
│  27    client_ref repetida en el lote                              │
│  31    SIN_COBERTURA: ningún proveedor cubre el banco 0099         │
│ [Descargar errores.csv]                                            │
│ Órdenes de pago por estado y proveedor                             │
│  A: SUBMITTED 3.200 · UNCERTAIN 0 · REJECTED_NO_FUNDS 0            │
│  B: SUBMITTED 1.700 · UNCERTAIN 40 · REJECTED_NO_FUNDS 0           │
└──────────────────────────────────────────────────────────────────┘
```

---

## 6. Business Rules & Constraints

1. **Formato CSV:** columnas `client_ref, beneficiary_name, beneficiary_account, bank_code, amount`. `amount` en centavos, entero > 0 y ≤ 100.000.000. `client_ref` de 1 a 64 caracteres `[A-Za-z0-9_-]`, única dentro del lote. Máximo 50.000 filas y 10 MB por archivo.
2. **Enrutamiento:** lo decide la matriz de cobertura versionada del Gateway: el primer proveedor de la preferencia (A, luego B) que cubre el `bank_code`; si ninguno, fila inválida con `SIN_COBERTURA`. La orden guarda el proveedor y la versión de la matriz y nunca cambia de proveedor.
3. **Maker-checker:** aprobador ≠ preparador; solo se aprueba un lote en `PENDING_APPROVAL`.
4. **Fondos JIT:** solo se reserva con un cupo de envío en mano; referencia de reserva = id de la orden.
5. **Fondos al aprobar (E1):** se reserva todo al aprobar; antes de enviar se vuelve a reservar si la reserva venció.
6. **Sin fondos:** rechazo inmediato `REJECTED_NO_FUNDS`, sin reintento, sin llamar al proveedor.
7. **Error transitorio explícito (503 o 429):** el pago no se creó; en JIT se libera la reserva y la orden vuelve a `READY`.
7b. **Cupo vencido (`SLOT_EXPIRED`):** el Gateway no llamó al proveedor. Si a la reserva le quedan más de dos vidas de cupo, o ya está debitada, se pide otro cupo; si no, se libera y `SENDING → READY`.
8. **Timeout:** según la política de la corrida (ver sección 1). `NAIVE_RETRY` lo trata como error transitorio; `QUERY_*` lo pasa a `UNCERTAIN`.
9. **`UNCERTAIN` con proveedor idempotente (`capabilities.idempotent`, hoy A):** `UNCERTAIN → SENDING` y reenvío con la misma clave al segundo siguiente.
10. **`UNCERTAIN` con proveedor no idempotente (hoy B):** consulta (`get_status`) después del retraso de estado usando el carril prioritario; si existe, `SUBMITTED`; si no, `SENDING` con un cupo nuevo y sin nueva reserva.
10b. **Revisión manual:** un incierto sin evidencia después de `manualReviewAfterMs` (48 h; 5 min en demo) pasa a `MANUAL_REVIEW` y no se consulta más.
10c. **Sin ramas por nombre:** ninguna regla compara el nombre del proveedor; todo sale de `capabilities`.
11. **Transiciones monótonas:** un estado terminal (`SUBMITTED`, `REJECTED_NO_FUNDS`, `CANCELLED`, `MANUAL_REVIEW`) nunca cambia.
12. **Cancelación:** solo afecta órdenes en `PENDING_APPROVAL` o `READY`.
13. **Carriles:** el individual y las consultas usan el carril prioritario; el masivo solo obtiene cupo si el bucket conserva la reserva prioritaria y si su propio subcupo lo permite. Si Redis no responde, cada réplica del Gateway usa una cuota local = cupo ÷ réplicas máximas.
14. **Reparto justo:** con carriles, el reclamo de órdenes `READY` intercala empresas en round-robin (S11, R10).
15. **Cuarentena:** ningún archivo se lee antes de tener la etiqueta `NO_THREATS_FOUND`; un archivo con amenaza rechaza el lote completo (`REJECTED`).
16. **Idempotency-Key:** la creación de lotes acepta la cabecera; una repetición devuelve el mismo resultado (Redis 24 h + índice único).
17. **Outbox:** cada cambio de estado de una orden y los hitos del lote escriben su evento en la misma transacción.

---

## 7. Data Model & Relationships

```
runs 1 ── * batches 1 ── * instructions 1 ── * instruction_events
                   1 ── * row_errors
runs 1 ── * outbox
```

| Entidad | Campos clave |
|---|---|
| `runs` | id, preset, funds_mode, lanes_mode, uncertain_policy, time_profile (json), balance_ratio, status, started_at, finished_at |
| `batches` | id, run_id, company, file_key, status, created_by, approved_by, idempotency_key, rows_total, rows_valid, rows_invalid, amount_total, results_key |
| `row_errors` | batch_id, row_num, reason |
| `instructions` (órdenes de pago) | id, run_id, batch_id, company, client_ref, bank_code, provider, coverage_version, amount, state, debit_state, attempts, next_check_at, uncertain_since, version |
| `instruction_events` | instruction_id, from_state, to_state, at, detail (append-only) |
| `outbox` | run_id, aggregate_id, event_type, payload, created_at, published_at |

Estados de lote: `UPLOADED` (en cuarentena) `→ VALIDATING → PENDING_APPROVAL → EXECUTING → COMPLETED`, más `CANCELLED`, `FAILED` (archivo ilegible) y `REJECTED` (malware).
Estados de orden de pago: `PENDING_APPROVAL → READY → QUEUED → SENDING → SUBMITTED | UNCERTAIN`, más `REJECTED_NO_FUNDS`, `CANCELLED` y `MANUAL_REVIEW`. `QUEUED` es un estado interno del dispatcher (tomada de la base, aún sin cupo). Eventos de outbox: `payment.submitted`, `payment.uncertain`, `payment.manual_review`, `payment.rejected_no_funds`, `payment.cancelled`, `batch.validated`, `batch.approved`, `batch.rejected`.

---

## 8. API/Service Dependencies

| Servicio | Uso | Contrato |
|---|---|---|
| RustFS | Buckets de cuarentena y de resultados (CSV, etiquetas de escaneo, `errores.csv`) | API S3 (`PutObject`, `GetObject`, `PutObjectTagging`, `GetObjectTagging`) |
| ElasticMQ | Colas `quarantine-uploaded` (escaneo) y `batch-clean` (ingesta), con DLQ | API SQS |
| Provider Gateway | Cupos de envío, envío, consulta, capacidades y matriz de cobertura | HTTP JSON (ver specs técnicas) |
| Redis | Limitador por proveedor y carril (dentro del Gateway); Idempotency-Key; esperas del tráfico individual | Scripts Lua atómicos, `SET NX` |
| Accounts (sim) | reserve, reserve-batch, confirm, release, consulta de saldo y métricas | HTTP JSON (ver specs técnicas) |
| Proveedor A/B (sim) | Crear pago, consultar estado, métricas; solo lo llama el Gateway | HTTP JSON (ver specs técnicas) |

---

## 9. Performance Requirements

- Ingesta: un lote de 50.000 filas validado e insertado en menos de 60 s en el equipo de referencia.
- Dispatcher: sostener 70 rps hacia A y 20 rps hacia B con latencia simulada de 20 a 80 ms y timeouts de 1,5 s.
- Panel: refresco cada 1 s sin degradar el envío (consultas agregadas por índice `run_id, state`).
- Reparto justo: con dos empresas de igual tamaño, la diferencia de avance no supera el 5 % del lote en ningún momento.

---

## 10. Security & Compliance

- Datos ficticios; no se cargan cuentas reales.
- El selector de usuario reemplaza la autenticación; es una desviación consciente del estándar (JWT) y se declara en el portal.
- Cuarentena y escaneo antes de cualquier lectura del archivo (doble de GuardDuty).
- Validación estricta de CSV en el servidor, límites de tamaño y filas, solo texto UTF-8, y neutralización de fórmulas (`=`, `+`, `-`, `@`) en el texto que se muestre y en `errores.csv`.
- Ningún secreto en el código: credenciales de RustFS y MySQL por variables de entorno con valores solo locales.

---

## 11. Testing Strategy

Ver `wenia-poc-test-strategy.md`. Los escenarios Gherkin de la sección 4 son la base de las pruebas de aceptación y del protocolo de ejecución de la PoC.
