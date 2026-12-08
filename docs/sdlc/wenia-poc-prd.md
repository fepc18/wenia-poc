# Product Requirements Document: wenia-poc (PoC de ejecución de Disbursements)

**Versión:** 2.0
**Fecha:** 2026-12-08
**Autor:** Felipe Pabón (Solutions Architect)
**Estado:** En revisión
**Cambios frente a v1.0:** alineado con la versión final de `disbursements-arquitectura.md` (2026-12-07). La PoC ahora pasa por un Provider Gateway con cupos de envío, usa MySQL 8.0 (Aurora MySQL 3 en el diseño), escanea los archivos en cuarentena, escribe outbox, reparte el cupo entre empresas y escala a revisión manual. Detalle en `01-brechas-arquitectura-final.md`.

---

## Executive Summary

wenia-poc es una prueba de concepto ejecutable, en contenedores, del motor de ejecución de Disbursements (pagos masivos de empresas a proveedores, empleados y contratistas). Simula el portal de la empresa, la cuarentena y el escaneo de archivos, la cola de ingesta, el Provider Gateway (cupos de envío, limitador global en Redis y matriz de cobertura), el servicio de Accounts y los proveedores bancarios A y B, para medir con datos reales de ejecución si **reservar fondos justo a tiempo (JIT) al ritmo del cupo del proveedor**, con carriles de prioridad, rechazo inmediato por falta de fondos y débito retenido ante respuestas inciertas, cumple los criterios de la sección 12 del documento de arquitectura frente a la alternativa de **reservar al aprobar**.

La PoC reemplaza la simulación de eventos discretos en Python (paso de 1 s, limitador perfecto) por procesos concurrentes reales: HTTP, latencia, timeouts, un token bucket distribuido en Redis y una base de datos con bloqueo de filas. Así valida también la limitación declarada en la sección 12: *"El limitador es exacto por segundo; la precisión de un token bucket distribuido en Redis se valida en la prueba de carga"*.

---

## Problem Statement

### Current Situation
La propuesta del squad reutiliza el flujo de Transfers: reservar fondos, enviar y actualizar. El caso impone tres tiempos incompatibles entre sí: las reservas de Accounts vencen a los 15 min, Risk puede tardar 24 h y el proveedor B tarda hasta 30 min en reflejar el estado de un pago (48 h para la confirmación final). Además B no es idempotente y ambos proveedores tienen cupos fijos (A 100 rps, B 25 rps) compartidos con el tráfico individual de Transfers.

### Pain Points
- **Reservas que vencen (R1):** reservar un lote de 50.000 filas al aprobar bloquea el saldo y la mayoría de reservas vence antes de enviarse. Impacto: pagos fallidos masivos o dinero bloqueado.
- **Duplicados en B (R2):** reintentar a ciegas un pago cuya respuesta se perdió crea un segundo pago irreversible. Impacto: pérdida de dinero.
- **Pago sin débito:** si la reserva vence durante la espera de 30 min para consultar B y el pago sí existía, se paga con fondos ya liberados. Impacto: sobregiro de la empresa.
- **Cupo compartido (R3):** un lote puede consumir el cupo de A y degradar el SLO del tráfico individual (99,95 %, p95 ≤ 500 ms).

### Why It Matters
R1 y R2 son los dos riesgos críticos del caso. Si la hipótesis es falsa cambia el contrato con Accounts y todo el modelo de fondos (ADR-002), y eso hay que saberlo en las semanas 1 y 2 del plan, no en la 9.

---

## Value Proposition

### What Makes Us Different
Es una PoC que se corre con un comando, muestra en vivo el efecto de cada decisión y compara las cuatro configuraciones de la sección 12 (E1–E4) con la misma carga y la misma semilla de comportamiento de los proveedores.

### Customer Benefits
1. **Evidencia para decidir:** métricas de integridad (vencidas, duplicados, sin débito) por configuración, no opiniones.
2. **Demostrable en la entrevista:** el portal muestra lotes, aprobación maker-checker, la ejecución y los criterios de éxito en verde o rojo.
3. **Reutilizable:** los dobles de Accounts y de proveedores sirven después como sandbox para pruebas de contrato del Provider Gateway.

### Competitive Landscape (alternativas de validación)
- **Simulación de eventos discretos (Python actual):** rápida y determinista, pero con limitador perfecto y sin concurrencia real.
- **Prueba de carga contra sandbox de proveedores (semana 9):** más fiel, pero llega tarde y depende de terceros.
- **wenia-poc:** punto intermedio, ejecutable hoy y sin dependencias externas.

---

## Success Criteria (Key Performance Indicators)

Los KPI son los criterios de éxito de la sección 12, evaluados para **E4 (diseño propuesto)**:

| KPI | Umbral | Medición en la PoC |
|-----|--------|--------------------|
| Reservas vencidas | 0 | Contador de vencimientos del doble de Accounts |
| Pagos duplicados en el proveedor | 0 | Referencias con más de un pago en el doble de A o B |
| Pagos ejecutados sin débito | 0 | Confirmaciones de débito rechazadas por reserva vencida |
| rps máximo hacia A y B | ≤ 100 y ≤ 25 (incluye consultas) | Pico por segundo medido por el propio proveedor, más respuestas 429 = 0 |
| Espera del tráfico individual por cupo, p95 | ≤ 1 s | Tiempo entre la llegada de un pago individual y la obtención de su token |
| Con fondos al 70 % | Pagos ejecutados ≤ saldo; el resto `REJECTED_NO_FUNDS` | Saldo nunca negativo; conteo por estado |
| Estabilidad | Los criterios se cumplen en 5 corridas | Corridas repetidas con la misma configuración |

Indicadores complementarios (no criterios): duración del envío masivo, dinero retenido máximo en reservas, cupos de envío vencidos, órdenes en revisión manual, eventos de outbox por tipo y avance por empresa (diferencia entre la empresa más rápida y la más lenta, escenario de calidad de R10).

---

## User Personas

### Persona 1: Ana, preparadora de pagos de la empresa
**Background:** analista de tesorería de una empresa cliente; prepara la nómina y pagos a proveedores. Uso semanal, proficiencia media.
**Goals:** cargar el archivo, ver qué filas fallaron y por qué, saber si alcanza el saldo.
**Pain Points:** no sabe si el lote va a quedar a medias por saldo; reprocesar un archivo completo por pocas filas malas.
**Uso en la PoC:** carga o genera el CSV y revisa el resumen de validación.

### Persona 2: Luis, aprobador de la empresa
**Background:** jefe de tesorería; aprueba lo que otro preparó (maker-checker). Uso semanal.
**Goals:** aprobar con un resumen claro (filas válidas, monto, aviso de saldo) y seguir la ejecución.
**Pain Points:** aprobar algo que se queda bloqueado horas o que paga dos veces.
**Uso en la PoC:** aprueba los lotes y observa su avance.

### Persona 3: Felipe, arquitecto evaluador (persona principal de la PoC)
**Background:** Solutions Architect; necesita evidencia para el caso y para el comité de arquitectura.
**Goals:** correr E1–E4 con fondos al 100 % y al 70 %, comparar métricas y registrar resultados en la sección 12.
**Pain Points:** la simulación en Python no convence a quien desconfía de un limitador perfecto.
**Uso en la PoC:** crea corridas, ajusta el perfil de tiempo y lee el panel de criterios.

---

## Feature Roadmap & Epics

### Epic 1: Portal de la empresa (simulado)
#### Feature 1.1: Carga de lote CSV — P0
Subir un CSV a nombre de una empresa (EMP-1, EMP-2 o EMP-3) o generar lotes de ejemplo (N filas, 65 % hacia bancos de A y 35 % hacia bancos de B, opción de filas inválidas, repartidos entre empresas). El archivo se guarda en el bucket de cuarentena y se encola su escaneo. Cada clic manda una `Idempotency-Key`: repetir la petición no crea lotes duplicados (S11 del documento, §9).
#### Feature 1.1b: Cuarentena y escaneo antimalware — P0
Ningún archivo se lee antes de escanearlo (S10, R8). El doble de GuardDuty etiqueta el objeto; un archivo con malware deja el lote en `REJECTED` y nunca llega al Ingestor. Botón "Lote con malware de prueba" (firma EICAR) para demostrarlo.
#### Feature 1.2: Resumen de validación — P0
Filas válidas, inválidas con motivo (incluye `SIN_COBERTURA` cuando ningún proveedor cubre el banco), monto total y aviso si supera el saldo disponible, sin reservar nada. Los errores se descargan como `errores.csv` desde el bucket de resultados.
#### Feature 1.3: Aprobación maker-checker — P0
Un usuario distinto al preparador aprueba. La API rechaza la aprobación del mismo usuario.
#### Feature 1.4: Cancelación de lote — P1
Antes de `SENDING`, las órdenes de pago pendientes pasan a `CANCELLED`. Cancelar después del envío (`cancelAfterSend` en las capacidades) queda fuera de alcance.

### Epic 2: Motor de ejecución
#### Feature 2.0: Provider Gateway — P0
Puerto único hacia los proveedores (S8): `request_send_slot`, `submit`, `get_status` y `capabilities`. Ningún worker llama directo a un proveedor. Un cupo de envío vive ~5 s; si vence, `submit` responde `SLOT_EXPIRED` sin llamar al proveedor. El Dispatcher decide por capacidades (idempotente o no), nunca por el nombre del proveedor.
#### Feature 2.1: Limitador global con carriles — P0
Token bucket en Redis dentro del Gateway; el carril prioritario (individual y consultas) tiene reserva y el masivo tiene tope (70 % de A, 80 % de B). Si Redis cae, cada réplica usa una cuota local = cupo ÷ réplicas máximas.
#### Feature 2.2: Reserva JIT y modo "reserva al aprobar" — P0
Modo de fondos configurable por corrida para comparar E1 con E2–E4.
#### Feature 2.3: Rechazo inmediato sin fondos — P0
Si Accounts rechaza la reserva, la orden de pago pasa a `REJECTED_NO_FUNDS` sin reintento (supuesto S1, opción c).
#### Feature 2.4: Manejo de respuesta incierta — P0
Tres políticas: reintento a ciegas, consultar sin retener débito, consultar reteniendo el débito. Un incierto sin evidencia pasa a `MANUAL_REVIEW` a las 48 h (5 min en el perfil demo) (S5, S12).
#### Feature 2.4b: Reparto justo entre empresas — P0
Con carriles, el carril masivo se reparte en round-robin por empresa (S11, R10): una empresa con un lote grande no deja esperando a otra.
#### Feature 2.5: Tráfico individual sintético — P0
Generador hacia A con base de 5 rps y pico de 80 rps, por el carril prioritario del Gateway.
#### Feature 2.6: Outbox — P1
Cada transición guarda su evento (`payment.*`, `batch.*`) en la misma transacción. El relay a EventBridge queda fuera de alcance.

### Epic 3: Dobles de dependencias
#### Feature 3.1: Accounts simulado — P0
Saldo atómico, reservas idempotentes por referencia con TTL, confirmación solo con reserva vigente, liberación y métricas.
#### Feature 3.2: Proveedores A y B simulados — P0
Cupo con respuesta 429 si se excede, latencia, 2 % de error transitorio, 3 % de respuesta perdida, idempotencia solo en A, estado de B visible con retraso.

### Epic 4: Observación y criterios
#### Feature 4.1: Panel de ejecución en vivo — P0
rps por proveedor frente al límite, avance por estado, saldo, reservado y debitado, cupos del Gateway, modo del limitador (Redis o cuota local), revisión manual, outbox y avance por empresa.
#### Feature 4.2: Panel de criterios de la sección 12 — P0
Cada criterio con su valor medido y estado cumple o no cumple.
#### Feature 4.3: Exportar resultados de la corrida en JSON — P1
Mismo formato que `resultados/*.json` de la simulación en Python, para comparar.

---

## Detailed User Stories

### Epic 1
#### HU-1.1: Cargar un lote
**Como** Ana **quiero** subir un CSV o generar uno de ejemplo **para** preparar un lote sin escribir el archivo a mano.
**Criterios:**
- [ ] El archivo se guarda en el bucket de cuarentena con una clave por lote y el lote muestra `UPLOADED` (en cuarentena).
- [ ] El escaneo y la ingesta corren en segundo plano a partir de mensajes en cola.
- [ ] Un archivo limpio pasa a `VALIDATING` y luego a `PENDING_APPROVAL`; uno con malware queda `REJECTED`.
- [ ] Repetir la petición con la misma `Idempotency-Key` devuelve el mismo lote.

#### HU-1.2: Ver el resumen de validación
**Como** Ana **quiero** ver filas válidas, inválidas con motivo y el monto total **para** corregir solo lo que falló.
**Criterios:**
- [ ] Una fila inválida no detiene las demás.
- [ ] Referencias de cliente repetidas en el lote se marcan inválidas.
- [ ] Un banco sin cobertura se marca `SIN_COBERTURA`.
- [ ] Puedo descargar `errores.csv`.
- [ ] Si el monto supera el saldo disponible se muestra un aviso, sin reservar.

#### HU-1.3: Aprobar un lote
**Como** Luis **quiero** aprobar el lote que preparó Ana **para** que se ejecute.
**Criterios:**
- [ ] Si el aprobador es el mismo preparador, la API responde 403.
- [ ] En modo JIT las órdenes pasan a `READY` sin tocar Accounts.
- [ ] En modo "reserva al aprobar" se reserva cada orden y las que no alcanzan pasan a `REJECTED_NO_FUNDS`.

### Epic 2
#### HU-2.1: Respetar el cupo del proveedor
**Como** Felipe **quiero** que el envío nunca supere el cupo de A y B **para** no incumplir el contrato.
**Criterios:**
- [ ] El proveedor simulado nunca registra más de su límite en un segundo ni responde 429.
- [ ] Agregar réplicas o hilos del dispatcher no aumenta el rps hacia el proveedor.
- [ ] Ningún proceso distinto del Gateway llama a un proveedor.

#### HU-2.2: Reservar justo a tiempo
**Como** Felipe **quiero** reservar en Accounts solo después de obtener un cupo de envío **para** que ninguna reserva venza.
**Criterios:**
- [ ] El orden es cupo de envío → reserva → `SENDING` persistido → `submit`.
- [ ] Si el cupo vence (`SLOT_EXPIRED`), se pide otro o la orden vuelve a `READY` liberando la reserva.
- [ ] En E4 el contador de reservas vencidas termina en 0.

#### HU-2.3: Rechazar sin fondos
**Como** Ana **quiero** saber qué pagos no se hicieron por saldo **para** reenviarlos en otro lote.
**Criterios:**
- [ ] Una reserva rechazada deja la orden en `REJECTED_NO_FUNDS` sin reintento.
- [ ] El saldo disponible nunca es negativo.

#### HU-2.4: No duplicar ni pagar sin débito
**Como** Felipe **quiero** manejar los timeouts como `UNCERTAIN` **para** no duplicar pagos en B ni pagar sin débito.
**Criterios:**
- [ ] Con un proveedor idempotente (A) se reenvía con la misma clave.
- [ ] Con uno no idempotente (B) se consulta después del retraso de estado y solo se reenvía si se demuestra que no existe; nunca se reenruta a A.
- [ ] La decisión usa `capabilities`, no el nombre del proveedor.
- [ ] En E4 el débito se confirma al detectar la incertidumbre.
- [ ] Un incierto que supera el umbral pasa a `MANUAL_REVIEW`.

#### HU-2.5: Proteger al tráfico individual
**Como** Felipe **quiero** que el pico individual no espere detrás del masivo **para** cumplir el SLO de Transfers.
**Criterios:**
- [ ] Con carriles, la espera p95 del individual es ≤ 1 s durante el pico.

#### HU-2.6: Repartir el cupo entre empresas
**Como** Felipe **quiero** que el carril masivo se reparta entre empresas **para** que en quincena ninguna acapare el cupo (R10).
**Criterios:**
- [ ] Con dos empresas y lotes del mismo tamaño, su avance es parejo durante toda la ejecución.

### Epic 4
#### HU-4.1: Ver criterios
**Como** Felipe **quiero** ver cada criterio de la sección 12 con su valor **para** decidir si la hipótesis se confirma.
**Criterios:**
- [ ] El panel muestra los 6 criterios medibles en una corrida, con valor y umbral.
- [ ] Puedo descargar el resultado en JSON.

---

## Constraints & Dependencies

### Technical Constraints
- Un solo lenguaje: **TypeScript**; portal y API en **Next.js 16** (App Router).
- Todo corre con `docker compose up`, sin cuenta AWS ni servicios externos.
- Equipo de referencia: portátil con 4 CPU y 8 GB libres para Docker.
- Los cupos de 100 y 25 rps se mantienen reales; lo que se escala es el volumen y los tiempos (TTL, retraso de B).

### Third-Party Integrations (todas simuladas)
| Real | Doble en la PoC |
|---|---|
| Amazon S3 (cuarentena y resultados) | RustFS (API S3) |
| GuardDuty Malware Protection for S3 | Worker `malware-scanner` (firma EICAR y texto UTF-8) |
| Amazon SQS | ElasticMQ (API compatible con SQS) |
| Aurora MySQL 3 | MySQL 8.0 |
| ElastiCache Redis | Redis 8 |
| Provider Gateway | Servicio `gateway` en TypeScript |
| Accounts, proveedores A y B | Servicio `sims` en TypeScript |

### Regulatory & Compliance
No hay datos reales. Los beneficiarios y cuentas del CSV de ejemplo son ficticios.

### Resource & Team Dependencies
Felipe como único responsable. Sin dependencias de otros equipos.

---

## Out of Scope

- Risk (la aprobación pasa directo a `READY`), Customers, Notifications, Kong y Audit en S3 con Object Lock.
- Confirmaciones finales (`CONFIRMED`: 2 h en A, 48 h en B), webhooks, reportes, compensaciones por rechazo final (`FAILED_COMPENSATED`).
- Cancelación después del envío (`CANCEL_REQUESTED`, `CANCEL_NOT_POSSIBLE`) y la API de operaciones para resolver `MANUAL_REVIEW`.
- Relay del outbox a EventBridge (la PoC solo escribe y cuenta los eventos).
- Autenticación real (JWT/Cognito) y autorización por rol consultada en Customers.
- Prioridad entre lotes y tráfico individual de la misma empresa, y pesos distintos por empresa (el reparto es round-robin simple).
- Caída del dispatcher entre la llamada y el registro (se documenta el manejo de `SENDING` al reiniciar, pero no se inyecta la falla).
- Alta disponibilidad, multi-AZ y escalado (en AWS: HPA por CPU y memoria, ADR-004).

---

## Timeline & Release Phases

### MVP (Fase 1) — antes de la entrevista
Epics 1 a 4 en P0, perfiles de tiempo "demo" y "completo", README.

### Fase 2 — opcional
Inyección de caída del dispatcher, segundo Gateway en paralelo para probar el limitador distribuido y la cuota local, carga de quincena con más empresas.

---

## Assumptions & Risks

### Key Assumptions
- El comportamiento de A y B del caso (cupos, idempotencia, retraso de estado) es el que modelan los dobles; los porcentajes de error (2 % y 3 %) son los de la simulación en Python.
- La reserva de Accounts es idempotente por referencia y permite liberar y confirmar por referencia (supuesto S2).
- Escalar los tiempos (TTL y retraso de B) conservando la relación retraso de B > TTL reproduce el mismo fenómeno que con los tiempos reales.

### Known Risks
| Riesgo | Mitigación |
|---|---|
| El portátil no sostiene 125 rps con latencia simulada | Perfil demo con volumen menor; métricas de CPU en el README |
| Desfase de reloj entre limitador y proveedor | El limitador usa el reloj de Redis y deja margen (capacidad del bucket pequeña) |
| La PoC se confunde con un resultado de producción | El panel y el README dicen que es un entorno simulado |

---

## Appendix: Glossary & Definitions

| Término | Definición |
|---|---|
| JIT | Reservar fondos justo antes de llamar al proveedor, con cupo de envío ya obtenido |
| Cupo de envío | Permiso de un solo uso que concede el Gateway para un envío; vence a los ~5 s |
| Orden de pago | Cada fila válida del lote (tabla `instructions`) |
| Carril | Subcupo del limitador: prioritario (individual y consultas) o masivo |
| `UNCERTAIN` | La llamada pudo o no crear el pago (timeout o respuesta perdida) |
| `REJECTED_NO_FUNDS` | Accounts rechazó la reserva; no se reintenta |
| `MANUAL_REVIEW` | Incierto sin evidencia después del umbral; lo resuelve operaciones |
| `SIN_COBERTURA` | Ningún proveedor cubre el banco del beneficiario |
| E1–E4 | Configuraciones comparadas en la sección 12 |
