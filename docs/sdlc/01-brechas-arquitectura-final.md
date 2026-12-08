# Brechas entre la PoC y la arquitectura final

**Fecha:** 2026-12-08 · **Base de comparación:** `disbursements-arquitectura.md` (versión del 2026-12-07), diagramas C4 (`c4-disbursements.drawio`, `c4-provider-gateway.drawio`) y máquina de estados (`estados.drawio`).
**PoC comparada:** `wenia-poc` del 2026-12-06 (código y `docs/sdlc/`).
**Estado (2026-12-08):** B1–B13 implementadas y D1–D6 aplicadas en los documentos v2.0. Corrida E4 demo con 6/6 criterios en verde.

La PoC se construyó antes de los últimos cambios del documento de arquitectura. Esta tabla lista qué cambió, qué hace la PoC hoy y qué se ajusta. La columna **Acción** dice si se implementa en código, solo se documenta o queda fuera de alcance.

## 1. Brechas que cambian el código

| # | Tema (sección del documento) | Arquitectura final | PoC antes del ajuste | Acción |
|---|---|---|---|---|
| B1 | Provider Gateway y su puerto (§6, §9, A.2, A.5) | El Dispatcher no lee Redis: pide un **cupo de envío** con `request_send_slot(carril)` y envía con `submit(orden, cupo)`. El Gateway encapsula el limitador, resuelve la ruta por cobertura y expone `get_status`, `cancel` y `capabilities`. Transfers también pasa por el Gateway | El Dispatcher y el tráfico individual toman tokens de Redis directamente y llaman a los proveedores | **Código:** nuevo contenedor `provider-gateway` con `POST /slots`, `POST /submit`, `GET /status`, `GET /capabilities` y `GET /coverage`. Dispatcher y tráfico individual pasan por él |
| B2 | Cupo de envío vencido, `SLOT_EXPIRED` (§6, §7.2, S8, A.6) | El cupo vive ~5 s. Si vence antes del `submit`, el Gateway responde `SLOT_EXPIRED` sin llamar al proveedor. Si la reserva sigue vigente, se pide otro cupo; si no, se libera y `SENDING → READY` (única transición hacia atrás) | No existe el concepto de cupo con vencimiento | **Código:** cupo con TTL en el Gateway, rama `SLOT_EXPIRED` en el Dispatcher y transición `SENDING → READY` permitida solo con ese motivo |
| B3 | Decidir por capacidades, no por nombre de proveedor (§9 "Abstracción de proveedores") | `capabilities` declara si el proveedor es idempotente, si admite cancelar y cómo confirma. Disbursements nunca hace `if proveedor == B` | El dominio y el Dispatcher ramifican por `provider === 'A'` | **Código:** `decideAfterSend` y la resolución de inciertos usan `capabilities.idempotent` |
| B4 | `MANUAL_REVIEW` (S5, S12, A.6) | Un incierto sin evidencia a las 48 h pasa a `MANUAL_REVIEW` | No existe; un incierto se consulta para siempre | **Código:** estado `MANUAL_REVIEW` y timer escalado por perfil (demo 5 min, completo 48 h). La API de operaciones para resolverlo queda fuera de alcance |
| B5 | Equidad entre empresas, round-robin ponderado (R10, S11) | El carril masivo se reparte por empresa para que ninguna acapare el cupo en quincena | Un solo saldo y orden FIFO por llegada | **Código:** columna `company` en lotes y órdenes; el reclamo intercala empresas cuando la corrida usa carriles (E3, E4). Los lotes de ejemplo se reparten entre empresas |
| B6 | Motor de base de datos (S7, ADR-003, §8) | **Aurora MySQL 3** (MySQL 8.0) con `FOR UPDATE SKIP LOCKED`, Oban sobre el motor Dolphin | PostgreSQL 17 | **Código (recomendado):** migrar a MySQL 8.0, sin `RETURNING` ni CTE de escritura. Valida que `SKIP LOCKED` y la máquina de estados funcionan en el motor elegido |
| B7 | Cuarentena y escaneo antimalware (S10, R8, A.4) | URL prefirmada a un bucket de cuarentena; GuardDuty escanea y etiqueta; solo los objetos limpios llegan al Ingestor por SQS; un archivo infectado rechaza el lote completo | El portal escribe en un bucket de entrada y encola la ingesta directamente | **Código:** bucket de cuarentena, worker `scanner` (doble de GuardDuty: firma EICAR y contenido binario) que etiqueta el objeto y encola solo lo limpio; estado de lote `REJECTED` |
| B8 | Bucket de resultados (A.4 paso 4, A.2) | Los errores por fila y el reporte quedan en un bucket de resultados; la API entrega una URL de descarga | Los errores solo se ven en la base (primeros 200) | **Código:** el Ingestor escribe `errores.csv` (fórmulas neutralizadas) en el bucket de resultados y el portal lo descarga |
| B9 | Cobertura en el Gateway y `SIN_COBERTURA` (§9 "Enrutamiento A/B") | Matriz de cobertura versionada en el Gateway; al registrar, si nadie cubre, se rechaza con `SIN_COBERTURA`; la ruta queda fija desde el primer intento | Lista de bancos fija en el dominio del portal; motivo de error en texto libre | **Código:** el Ingestor consulta la cobertura al Gateway; motivo `SIN_COBERTURA`; el proveedor elegido y la versión de la regla se guardan en la orden |
| B10 | Idempotencia en la API (§9) | `Idempotency-Key` en Redis más restricción única en la base | Sin idempotencia en la creación de lotes | **Código:** `Idempotency-Key` en `POST /api/runs/:id/batches` (Redis `SET NX` + índice único) |
| B11 | Outbox y eventos de dominio (§9, ADR-003) | Cada transición guarda su evento de outbox en la misma transacción (`payment.submitted`, `payment.uncertain`, `payment.rejected`, `payment.cancelled`, `batch.validated`, `batch.approved`) | Solo historial de transiciones | **Código:** tabla `outbox` escrita en la misma transacción; el panel muestra los eventos por tipo. El relay a EventBridge queda fuera de alcance |
| B12 | Redis no disponible (§7.2) | El Gateway cae a una cuota local fija por pod = cupo ÷ réplicas máximas; nunca supera el límite | Sin Redis, el Dispatcher se detiene | **Código:** cuota local en el Gateway cuando Redis falla |
| B13 | Terminología | "Orden de pago" | "Instrucción" en la interfaz | **Código y docs:** la interfaz y los documentos dicen "orden de pago" (la tabla conserva el nombre `instructions`, igual que el modelo de datos del documento) |

## 2. Brechas que solo cambian documentos

| # | Tema | Cambio en los .md de la PoC |
|---|---|---|
| D1 | Escalado (ADR-004) | Quitar KEDA y Karpenter de la equivalencia AWS: HPA solo por CPU y memoria, throughput fijado por topes y aumentos administrados; managed node group dedicado |
| D2 | Cómputo (ADR-005) | Workers Elixir en EKS; mencionar que la PoC los representa con procesos Node |
| D3 | Región (S13) | `us-east-2` en la equivalencia AWS y en la configuración de los dobles |
| D4 | Fondos (S1) | Ya alineado (`REJECTED_NO_FUNDS` sin reintento); se actualizan las referencias a los supuestos renumerados (S1 a S13) |
| D5 | Numeración de secciones | La PoC se describe en la sección 12 del documento (antes 10.3); las fitness functions ahora son "chequeos automáticos en el pipeline" (§13) |
| D6 | Riesgos nuevos | R10 (pico de quincena) y su escenario de calidad entran al PRD como objetivo secundario |

## 3. Fuera de alcance (se mantiene)

Risk (la aprobación pasa directo a `READY`), Customers, Kong y su rate limiting por empresa, confirmaciones finales (`CONFIRMED`), webhooks de A, reportes de B, crédito compensatorio (`FAILED_COMPENSATED`), cancelación después del envío (`CANCEL_REQUESTED` / `CANCEL_NOT_POSSIBLE`, aunque `capabilities` ya la declara), API de operaciones para `MANUAL_REVIEW`, auditoría en S3 con Object Lock, relay del outbox a EventBridge y autenticación real.

## 4. Lo que no se toca

- `wenia-arquitectura/poc/sim_disbursements.py`: es la simulación que respalda los números de la sección 12 del documento. Sus resultados siguen siendo válidos para la hipótesis y no depende del Gateway ni del motor de base de datos.
- El documento de arquitectura: la sección 12 y el Anexo C todavía describen solo la simulación en Python. Conviene añadir una línea que apunte a esta PoC ejecutable cuando tenga resultados.
