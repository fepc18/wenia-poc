# Test Strategy: wenia-poc (TypeScript full-stack)

**Versión:** 2.0 · **Fecha:** 2026-12-08 · **Estado:** En revisión
**Cambios frente a v1.0:** pruebas del Provider Gateway, de capacidades, cupo vencido, revisión manual, cobertura, escaneo y cuota local; MySQL en lugar de PostgreSQL; referencias a la sección 12 y a los chequeos automáticos del pipeline (§13).
**Insumos:** `wenia-poc-technical-specs.md`, escenarios Gherkin de `wenia-poc-functional-specs.md`
**Herramientas:** Vitest 5 (unitarias e integración), `curl` (smoke), Playwright (E2E, fase 2)

La PoC tiene dos tipos de prueba distintos y conviene no mezclarlos:

1. **Pruebas del software de la PoC:** verifican que el portal, los workers y los dobles hacen lo que dicen las specs. Si fallan, la PoC no sirve como evidencia.
2. **Ejecución del experimento:** las corridas E1–E4 que producen los resultados de la sección 12. No son pruebas de software; tienen su propio protocolo (sección 8).

---

## 1. Pirámide

| Nivel | Proporción | Qué cubre | Estado |
|---|---|---|---|
| Unitarias | ~70 % | Dominio puro (máquina de estados, decisiones por capacidades, cupo vencido, revisión manual, validación CSV y cobertura, escaneo, criterios, parámetros del limitador y cuota local), el Provider Gateway en memoria y los dobles de Accounts y proveedores | **70 pruebas, implementadas** |
| Integración | ~20 % | Limitador Lua contra Redis real, repositorio contra MySQL real, cuarentena → escaneo → ingesta (S3 → SQS → MySQL) | Especificadas (sección 4); el flujo completo se verificó a mano con la infraestructura de compose |
| E2E / smoke | ~10 % | `/api/health` y flujo corrida → lote → aprobación por API | Smoke especificado (sección 7); E2E con Playwright en fase 2 |

## 2. Unitarias: dominio (`packages/shared/test`)

| Archivo | Casos clave |
|---|---|
| `state-machine.test.ts` (32) | JIT reserva solo con `NONE`/`RELEASED`; reserva al aprobar re-reserva; ACK confirma; 503 libera en JIT y conserva en APPROVAL; E2 reintenta a ciegas; E4 retiene el débito; la decisión depende de `capabilities.idempotent` y no del nombre (un proveedor idempotente reenvía, uno no idempotente consulta tras el retraso); consulta sin pago → `SENDING`; `SLOT_EXPIRED` pide otro cupo o vuelve a `READY` liberando; escalado a `MANUAL_REVIEW` por umbral; `UNCERTAIN` ya no vuelve a `READY`; eventos de outbox por transición; estados terminales inmutables |
| `csv.test.ts` (15) | Filas inválidas por cada regla; referencia repetida; `SIN_COBERTURA` con la matriz versionada; generador con 65 % ± 3 % hacia A, filas inválidas exactas y determinismo por semilla; neutralización de fórmulas; escaneo: EICAR → amenaza, binario → no es texto, CSV limpio → sin amenaza |
| `limiter-params.test.ts` (6) | capacidad + tasa ≤ 90 % del contrato (A y B, con y sin carriles); subcupo masivo 70 % / 80 %; FIFO sin reserva; cuota local por réplica: la suma de n réplicas no supera el contrato |
| `criteria.test.ts` (4) | Corrida limpia cumple 6/6; duplicado falla antes de terminar; debitar más que el saldo falla; una respuesta 429 incumple rps; `MANUAL_REVIEW` cuenta como resuelta |

Ejemplo (Vitest, tabla de casos):

```ts
it.each([
  ['NONE', true], ['RELEASED', true], ['RESERVED', false], ['DEBITED', false], ['UNFUNDED', false],
] as const)('JIT con %s → %s', (debit, expected) => {
  expect(needsReservation(E4, debit)).toBe(expected);
});
```

## 3. Unitarias: Gateway y dobles

| Archivo | Casos clave |
|---|---|
| `services/gateway/test/gateway.test.ts` (5) | El cupo se enruta por cobertura; banco sin proveedor → `SIN_COBERTURA`; `submit` con cupo vencido o reutilizado → `SLOT_EXPIRED` sin llamar al proveedor; sin Redis concede con cuota local y lo cuenta; capacidades declaradas |
| `services/sims/test/accounts.test.ts` (4) | Reserva idempotente; nunca sobre-compromete; confirmación única; reserva vencida libera saldo y su confirmación cuenta como pago sin débito |
| `services/sims/test/provider.test.ts` (4) | A idempotente; B duplica al reenviar; 429 por encima del cupo y registro de `maxRps`; B solo muestra el pago tras el retraso |

Los dobles son parte del instrumento de medición: si cuentan mal, los criterios mienten. Por eso tienen pruebas propias.

## 4. Integración (especificadas)

Se ejecutan con la infraestructura de compose arriba (`docker compose up -d mysql redis s3 sqs`) y `npm run test:int` (fase 2).

| Prueba | Afirmación |
|---|---|
| Limitador, un proceso | 2.000 solicitudes masivas concurrentes hacia A: ningún segundo de reloj de Redis concede más de 90 tokens |
| Limitador, prioridad | Con 48 workers masivos y llegadas prioritarias a 80/s, la espera p95 del prioritario ≤ 100 ms |
| Limitador, distribuido | Dos procesos Node con el mismo bucket: la suma por segundo no supera la tasa + capacidad |
| Repositorio | `claimReady` con `SKIP LOCKED` en MySQL 8.0 desde dos conexiones nunca entrega la misma orden dos veces |
| Repositorio | `claimReady` con dos empresas intercala sus órdenes (round-robin) |
| Repositorio | `transition` con estado esperado incorrecto no modifica la fila ni inserta evento ni outbox; con estado correcto escribe los tres en una transacción |
| Gateway distribuido | Dos réplicas del Gateway con el mismo Redis: la suma por segundo no supera tasa + capacidad; al detener Redis, la suma de cuotas locales tampoco |
| Escaneo | Un objeto con EICAR queda `THREATS_FOUND` y el lote `REJECTED`; el Ingestor rechaza un objeto sin etiqueta limpia |
| Ingesta | Un CSV con 25 filas inválidas deja el lote en `PENDING_APPROVAL` con 25 `row_errors` y `errores.csv` en el bucket de resultados; un reintento del mismo mensaje no duplica órdenes |
| Idempotencia | Dos `POST` con la misma `Idempotency-Key` devuelven los mismos lotes |

## 5. Pruebas de seguridad

| Caso | Esperado |
|---|---|
| `POST /api/batches/:id/approve` sin cabecera `X-Demo-User` | 400 |
| Aprobar con el mismo usuario que preparó | 403 |
| `id` no numérico o `batchId` que no es UUID | 400, sin consulta a la base |
| CSV de 11 MB | 413 |
| Fila con `beneficiary_name` = `=HYPERLINK(...)` | Se guarda como texto; se muestra y se exporta en `errores.csv` con comilla inicial |
| Archivo con la firma EICAR | Lote `REJECTED`; ninguna fila ingresada |
| `Idempotency-Key` con caracteres no permitidos o de más de 128 | 400 |
| Error interno | 500 con mensaje genérico; el detalle solo en logs |

## 6. Cobertura objetivo

| Paquete | Objetivo |
|---|---|
| `packages/shared/src/domain` | 100 % de ramas en `state-machine.ts` y `criteria.ts` (son el corazón del experimento) |
| `services/sims/src` | ≥ 90 % |
| `services/gateway/src` | ≥ 90 % (es el único punto que habla con los proveedores) |
| `services/workers/src` | Cubierto por integración y por las corridas |
| `apps/portal` | Smoke y E2E |

## 7. Smoke test suite (post-arranque)

```bash
# 1. Todas las dependencias responden
curl -fsS http://localhost:3000/api/health | jq -e '.ok == true'

# 2. Se puede crear una corrida E4 demo (sin aprobar lotes, no envía nada)
curl -fsS -X POST http://localhost:3000/api/runs -H 'content-type: application/json' \
  -d '{"preset":"E4","timeProfile":"demo","balanceRatio":1,"seed":42,"individualTraffic":false}' | jq -e '.run.id'

# 3. Finalizarla para dejar el entorno limpio
curl -fsS -X POST http://localhost:3000/api/runs/<id>/finish
```

El smoke no aprueba lotes, así que no ejecuta pagos ni produce resultados de la sección 12. `/api/health` incluye MySQL, Redis, ambos buckets, ambas colas, el Provider Gateway y los dobles.

## 8. Protocolo de ejecución del experimento (cuando Felipe decida correrlo)

1. `docker compose up -d --build` y smoke en verde.
2. Para cada configuración E1, E2, E3, E4 con fondos al 100 %: crear corrida, "Generar lotes" como `ana` (quedan en EMP-1 y EMP-2), aprobar ambos como `luis`, esperar a que la corrida pase a `FINISHED`, exportar JSON a `resultados/`.
3. Repetir E4 y E3 con fondos al 70 %.
4. Repetir E4 con semillas 1 a 5 (estabilidad).
5. Comparar con `resultados/seed42_fondos100.json` y `seed42_fondos70.json` de la simulación en Python. Las diferencias esperadas se deben a la concurrencia real y al margen del limitador (90 % del contrato); cualquier otra diferencia es un hallazgo.
6. Registrar en la sección 12 del documento solo después de revisar los resultados.

**Corrida E4 demo del 2026-12-08 (semilla 42, fondos 100 %, tráfico individual activo, servicios nativos sobre la infraestructura de compose):** 9.960/9.960 órdenes `SUBMITTED`, 6/6 criterios cumplen. Reservas vencidas 0, duplicados 0, pagos sin débito 0, rps máximo A/B 87/21 con 0 respuestas 429, espera individual p95 < 0,01 s, 0 cupos de envío vencidos, EMP-1 y EMP-2 con avance parejo. Pendiente: E1–E3, fondos al 70 % y las 5 semillas.

**Predicciones a verificar (de la simulación en Python):** E1 con reservas vencidas, E2 con duplicados en B, E3 con pagos sin débito, E4 con 0 en las tres métricas de integridad.

## 9. Chequeos automáticos en el pipeline (§13 del documento)

- El rps hacia cada proveedor nunca supera el 90 % del contrato, ni con Redis caído: `limiter-params.test.ts` (diseño, incluida la cuota local) y `maxRps` en cada corrida (ejecución).
- La máquina de estados no tiene regresiones ni doble débito: `state-machine.test.ts` y la métrica `confirmExpired` + `ALREADY_DEBITED`.
- Ningún código decide por el nombre del proveedor: `grep -rn "provider === '[AB]'" services/workers/src packages/shared/src/domain/state-machine.ts` debe salir vacío.
- Ningún worker llama a un proveedor directo: `grep -rn "providers\.create" services/workers apps` debe salir vacío; solo `services/gateway` crea o consulta pagos.

## 10. Integración en CI (fase 2)

Orden: `npm run typecheck` → `npm test` → build del portal → `docker compose build` → integración con compose → smoke.

## 11. Checklist

- [x] Unitarias de dominio, Gateway y dobles en verde (70/70)
- [x] Tipos en verde en los cinco paquetes
- [x] Build de producción del portal en verde
- [ ] Integración automatizada contra Redis y MySQL reales (verificada a mano)
- [x] Smoke con la infraestructura arriba (health en verde)
- [x] Corrida E4 demo (6/6)
- [ ] Resto de corridas del protocolo (sección 8)
