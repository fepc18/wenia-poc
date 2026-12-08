# wenia-poc · PoC de Disbursements

Prueba de concepto ejecutable de la sección 12 (*Prueba de concepto*) del documento de arquitectura de Disbursements, alineada con su versión final (2026-12-07): **¿reservar fondos justo a tiempo (JIT), al ritmo del cupo del proveedor, con carriles de prioridad, rechazo inmediato sin fondos y débito retenido ante respuestas inciertas, cumple los criterios de integridad frente a reservar al aprobar?**

Todo corre en contenedores: un portal en Next.js que simula el de la empresa, el **Provider Gateway** (único que habla con los proveedores, con cupos de envío y matriz de cobertura), los workers del motor de ejecución, un escáner antimalware que hace de GuardDuty, y dobles de S3, SQS, Redis, MySQL 8.0 (Aurora MySQL 3 en el diseño), Accounts y los proveedores A y B.

## Requisitos

- Docker Desktop (o Docker Engine con Compose v2) con al menos 4 CPU y 6 GB de memoria asignados.
- Puertos libres: 3000 (portal), 3306 (MySQL) y 9001 (consola de S3). Se cambian en `.env` (ver `.env.example`).

No hace falta Node ni cuenta de AWS para ejecutarla.

> **Si ya habías corrido la versión anterior (PostgreSQL):** ejecuta `docker compose down -v` una vez antes de levantar esta versión.

## Ejecutar en 4 pasos

```bash
# 1. Levantar todo (la primera vez tarda unos minutos en construir las imágenes)
docker compose up -d --build

# 2. Verificar que todas las dependencias responden ("ok": true)
curl -s http://localhost:3000/api/health
```

3. Abre **http://localhost:3000** y crea una corrida (por defecto **E4**, perfil **Demo**, saldo **100 %**).
4. En la corrida:
   - Con el usuario **ana** (arriba a la derecha) pulsa **Generar 2 lotes de ejemplo** (quedan a nombre de EMP-1 y EMP-2). Pasan por cuarentena y escaneo, y luego por validación; espera a que queden en `PENDING_APPROVAL`.
   - Opcional: pulsa **Lote con malware de prueba**. El escaneo lo rechaza (`REJECTED`) sin leerlo.
   - Cambia el usuario a **luis** y pulsa **Aprobar** en cada lote (ana no puede aprobar lo que preparó).
   - Observa el panel: rps hacia A y B frente al cupo, órdenes de pago por estado, saldo, cupos del Gateway, eventos de outbox, avance por empresa y los **criterios de la sección 12**. En el perfil Demo la corrida termina sola en 4 a 6 minutos.
   - Pulsa **Exportar JSON** para guardar el resultado.

Para detener: `docker compose down`. Para empezar desde cero (borra corridas y archivos): `docker compose down -v`.

## Qué comparar

| Configuración | Fondos | Carriles | Respuesta incierta | Qué debería mostrar |
|---|---|---|---|---|
| E1 | Reserva al aprobar | FIFO | Reintento a ciegas | Reservas vencidas |
| E2 | JIT | FIFO | Reintento a ciegas | Duplicados en B, espera del individual alta |
| E3 | JIT | Carriles | Consulta sin retener débito | Pagos sin débito |
| **E4** | **JIT** | **Carriles** | **Consulta con débito retenido** | **0 vencidas, 0 duplicados, 0 sin débito** |

Repite E4 y E3 con **saldo 70 %**: lo que no alcanza debe quedar en `REJECTED_NO_FUNDS`, sin reintento y sin saldo negativo.

### Perfiles de tiempo

| | Demo | Completo (sección 12) |
|---|---|---|
| Lotes | 2 × 5.000 filas | 2 × 50.000 filas |
| TTL de reserva | 60 s | 15 min |
| Retraso de estado de B | 120 s | 30 min |
| Pico individual | 80 rps por 60 s | 80 rps por 10 min |
| Incierto a revisión manual | 5 min | 48 h |
| Duración | ~5 min | 30 a 60 min |

Los cupos (A 100 rps, B 25 rps) son reales en ambos perfiles. El perfil demo conserva la condición clave: el retraso de B es mayor que el TTL.

## Qué hay adentro

| Contenedor | Qué hace |
|---|---|
| `portal` | Next.js 16: interfaz y API (corridas, lotes con `Idempotency-Key`, aprobación maker-checker, métricas, descarga de `errores.csv`) |
| `malware-scanner` | Doble de GuardDuty: escanea el archivo en el bucket de cuarentena, lo etiqueta y solo deja pasar lo limpio |
| `ingestor` | Toma el archivo limpio, valida filas y cobertura (`SIN_COBERTURA`), inserta órdenes de pago y escribe `errores.csv` |
| `provider-gateway` | Puerto único hacia los proveedores: cupos de envío (~5 s), limitador en Redis con carriles, cuota local si Redis cae, matriz de cobertura, capacidades, envío y consulta |
| `dispatcher` | Reparto justo por empresa → cupo de envío → reserva JIT → `SENDING` → `submit` → confirmar o retener; resuelve `UNCERTAIN` según las capacidades del proveedor y escala a `MANUAL_REVIEW` |
| `transfers-traffic` | Tráfico individual hacia A por el carril prioritario del Gateway (5 rps, pico 80 rps) |
| `accounts` | Doble de Accounts: saldo, reservas con TTL, confirmación y liberación |
| `provider-a`, `provider-b` | Dobles de proveedores: cupo con 429, 2 % de error, 3 % de respuesta perdida; A idempotente, B no y con estado diferido |
| `mysql`, `redis`, `s3` (RustFS), `sqs` (ElasticMQ) | Dobles de Aurora MySQL 3, ElastiCache, S3 (cuarentena y resultados) y SQS (escaneo e ingesta, con DLQ) |

## Subir tu propio CSV

Columnas: `client_ref,beneficiary_name,beneficiary_account,bank_code,amount`. Monto entero en pesos. Elige la **empresa** antes de subirlo. Bancos con cobertura (matriz `cov-2026-12-07` del Gateway): A = `0001, 0002, 0007, 0013, 0019`; B = `0051, 0052, 0060`. Otro banco deja la fila inválida con `SIN_COBERTURA`. Máximo 50.000 filas y 10 MB, texto UTF-8.

```csv
client_ref,beneficiary_name,beneficiary_account,bank_code,amount
NOM-0001,Ana Pérez,123456789,0001,1500000
NOM-0002,Luis Gómez,987654321,0051,2300000
```

## Problemas comunes

| Síntoma | Solución |
|---|---|
| `/api/health` con algún servicio en `error` | Espera 20 s y repite; si sigue, `docker compose logs <servicio>` |
| El lote se queda en `UPLOADED` | Está en cuarentena: `docker compose logs malware-scanner ingestor` (la cola o S3 aún no estaban listos; los workers se reinician solo) |
| Un lote quedó `REJECTED` | El escaneo encontró una amenaza o el archivo no es texto; revisa `docker compose logs malware-scanner` |
| "Ya hay una corrida activa" | Abre la corrida activa y pulsa **Finalizar corrida** |
| Puerto 3000 o 3306 ocupado | Copia `.env.example` a `.env` y cambia `PORTAL_PORT` o `MYSQL_PORT` |
| rps por debajo de lo esperado | Sube CPU y memoria de Docker Desktop; revisa `docker stats` |

## Desarrollo

```bash
npm install
npm run typecheck   # tipos de los cinco paquetes
npm test            # 70 pruebas unitarias: dominio, Provider Gateway y dobles
```

## Documentación (sdlc-toolkit)

Los entregables de diseño están en [`docs/sdlc/`](docs/sdlc/00-pipeline.md): brechas frente a la arquitectura final, PRD, specs funcionales, diseño UX/UI, specs técnicas, estrategia de pruebas y spec de despliegue local (v2.0).

## Limitaciones

- Un solo saldo compartido por las empresas de ejemplo y montos iguales en los lotes; reparto round-robin sin pesos.
- Sin Risk, Kong, confirmaciones finales, webhooks, reportes ni compensaciones.
- Sin cancelación después del envío ni API de operaciones para `MANUAL_REVIEW`; el outbox se escribe y se cuenta, pero no se publica en EventBridge.
- Usuario simulado en lugar de autenticación real.
- Los resultados dependen de la CPU del equipo; el limitador deja 10 % de margen sobre el cupo contractual.
