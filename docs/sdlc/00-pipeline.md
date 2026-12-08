# Pipeline SDLC de la PoC (sdlc-toolkit)

**Proyecto:** wenia-poc · **Fecha:** 2026-12-08 (v2.0) · **Autor:** Felipe Pabón (con Claude)
**Origen:** sección 12 (*Prueba de concepto*) de `disbursements-arquitectura.md`, versión final del 2026-12-07 (ADR-001 a ADR-005, supuestos S1–S13, riesgos R1–R10).
**v2.0:** todos los documentos se alinearon con la arquitectura final; las brechas y lo que quedó fuera de alcance están en `01-brechas-arquitectura-final.md`.

La PoC no es un producto nuevo sino un experimento técnico que valida una hipótesis de arquitectura ya documentada. Por eso solo se corren las etapas del pipeline que aportan algo a un experimento ejecutable, y las demás se marcan como cubiertas por otro documento o fuera de alcance.

```
📋 PRODUCT DEVELOPMENT LIFECYCLE PIPELINE · wenia-poc
═══════════════════════════════════════════════════════════
── FASE A · DESCUBRIR ─────────────────────────────────────
[0]  Product Discovery      OMITIDA   El problema ya está validado en el caso (R1, R2)
[1]  Product Design (PRD)   ✓ COMPLETADA  → wenia-poc-prd.md
── FASE B · CONSTRUIR ─────────────────────────────────────
[2]  Arquitectura (arc42)   CUBIERTA  disbursements-arquitectura.md (versión final, diagramas C4 y de estados)
[3]  Evaluación (ATAM)      CUBIERTA  Riesgos R1–R10 y supuestos S1–S13 del documento base
[4]  Revisión arquitectura  CUBIERTA  Brechas PoC vs. arquitectura final → 01-brechas-arquitectura-final.md
[5]  Specs funcionales      ✓ COMPLETADA  → wenia-poc-functional-specs.md
[6]  Diseño UX/UI           ✓ COMPLETADA  → wenia-poc-ux-ui-design.md (Modo B)
[7]  Specs técnicas         ✓ COMPLETADA  → wenia-poc-technical-specs.md
[8]  Estrategia de pruebas  ✓ COMPLETADA  → wenia-poc-test-strategy.md
[9]  Specs de despliegue    ✓ COMPLETADA  → wenia-poc-local-deployment-spec.md (docker compose)
── FASE C · LANZAR Y CRECER ───────────────────────────────
[10] Product Analytics      FUERA DE ALCANCE  Las métricas de la PoC son técnicas (criterios de la sección 12)
[11] Go-to-Market           FUERA DE ALCANCE  No se lanza a clientes
[12] Growth Strategy        FUERA DE ALCANCE
═══════════════════════════════════════════════════════════
```

## Decisiones de adaptación del toolkit

| Tema | Lo que propone el toolkit | Lo que se hace en la PoC | Por qué |
|---|---|---|---|
| Lenguaje | React (Vite) + Golang | **Next.js 16 + TypeScript** en front, API y workers | Pedido explícito: un solo lenguaje y Next.js para el portal |
| Specs técnicas backend | Plantilla Golang (cmd/internal) | Misma separación por capas (dominio, aplicación, infraestructura) en TypeScript | Se conserva el principio de clean architecture, cambia el lenguaje |
| Despliegue | Azure, AWS o DigitalOcean con Terraform | **docker compose local**, con la equivalencia a AWS documentada (EKS, Aurora MySQL 3, GuardDuty, `us-east-2`) | La PoC debe correr en un portátil sin cuenta AWS |
| Base de datos | — | **MySQL 8.0**, el motor de Aurora MySQL 3 elegido en S7 | Validar `SKIP LOCKED` y la máquina de estados en el motor real del diseño |
| Seguridad | JWT, rate limit, CORS | Usuario simulado (preparador y aprobador) sin JWT | Fuera de la hipótesis; queda como desviación explícita |
| Estado cliente | React Query + Zustand | Solo React Query | No hay estado global de cliente que lo justifique |

## Orden de lectura

0. `01-brechas-arquitectura-final.md`: qué cambió en la arquitectura final y cómo se reflejó en la PoC.
1. `wenia-poc-prd.md`: qué se valida y cómo se sabe si la hipótesis es cierta.
2. `wenia-poc-functional-specs.md`: flujos, reglas y criterios Gherkin.
3. `wenia-poc-ux-ui-design.md`: pantallas del portal simulado.
4. `wenia-poc-technical-specs.md`: contenedores, Provider Gateway, contratos, limitador, modelo MySQL y máquina de estados.
5. `wenia-poc-test-strategy.md`: pruebas y protocolo de ejecución de la PoC.
6. `wenia-poc-local-deployment-spec.md`: docker compose y su equivalencia en AWS.

## Estado

Entregables de diseño completos y alineados con la arquitectura final. Primera ejecución: corrida E4 demo del 2026-12-08 con 6/6 criterios en verde (detalle en `wenia-poc-test-strategy.md`, sección 8). Faltan E1–E3, fondos al 70 % y las 5 semillas antes de registrar resultados en la sección 12.
