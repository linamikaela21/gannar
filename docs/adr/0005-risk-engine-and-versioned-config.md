# ADR-5 — Motor de riesgo por score + hard limits, con configuración versionada

- **Estado:** Aceptada
- **Fecha:** 2026-12-18

## Contexto

Hoy se acepta toda apuesta con saldo. Hay que decidir en tiempo real, dentro de la transacción de `reserve`, si se acepta, con una explicación auditable, y un operador debe poder ajustar las reglas sin deploy. El enunciado no fija las reglas: los parámetros por defecto son **supuestos razonados para esta prueba, no reglas reales de una casa de apuestas**.

## Decisión

**Dos capas, en código puro sin I/O** (`packages/core/src/risk/engine.ts`, testeado con tests unitarios):

1. **Score 0–100** = Σ peso × señal ∈ [0, 1]. Señales y pesos por defecto:

   | Señal                                   | Peso |
   | --------------------------------------- | ---- |
   | Exposición abierta del jugador          | 25   |
   | Frecuencia (apuestas por ventana)       | 15   |
   | Salto de monto (stake / EWMA del stake) | 15   |
   | Potential payout                        | 15   |
   | Concentración en el evento              | 10   |
   | Proporción de apuestas en vivo          | 10   |
   | Utilización de la exposición global     | 10   |

   Niveles: `LOW < 20 ≤ MEDIUM < 40 ≤ HIGH < 60 ≤ CRITICAL`. Se recalibraron desde 25/50/75 porque con esos umbrales un patrón muy anómalo con exposición alta quedaba en HIGH.

2. **Hard limits, siempre**, ajustados por nivel: saldo, stake mínimo/máximo, payout máximo, cuota máxima y liability de jugador, evento, mercado y global. El nivel multiplica los topes de stake, payout y liability del jugador (HIGH × 0,5; CRITICAL × 0,1; un factor 0 rechaza todo). Si la apuesta tiene alguna selección en vivo, esos topes se multiplican además por el factor en vivo (`liveFactorBps`, 0,5 por defecto; 0 rechaza las apuestas en vivo con `LIVE_BLOCKED`): en vivo la cuota se mueve mientras se apuesta y el riesgo es mayor.

- Las señales se calculan con **contadores mantenidos en la fila del jugador** (ventana de frecuencia, EWMA del stake, `requests_analyzed`, liability abierta), actualizados bajo el mismo lock. No hay escaneos de historial en el camino caliente.
- **Cada decisión es explicable:** `risk_decisions` guarda resultado, `reasonCode`, límite y valor observado, score, nivel, señales, límites evaluados, exposición, versión de configuración y tiempos por fase. El back office la muestra tal cual.
- **Configuración versionada y append-only:** cada cambio inserta una fila en `risk_config_versions` (trigger contra `UPDATE`/`DELETE`) con autor, motivo y diff. El historial es el log de auditoría.
- **Se aplica a la siguiente apuesta:** `reserve` lee el número de versión vigente **dentro de su transacción** (una fila indexada) y solo vuelve a leer y validar el JSON cuando el número cambia. La caché nunca expira por tiempo, así que un límite reducido y confirmado se respeta desde la siguiente `reserve`, en cualquier réplica.
- La configuración se valida con un esquema zod estricto antes de publicarse.

## Alternativas descartadas

- **Modelo de ML o servicio de scoring externo.** Sin datos históricos para entrenarlo, añade latencia de red dentro de la transacción y no es explicable.
- **Motor de reglas genérico (DSL, json-rules-engine).** Más flexible, pero difícil de validar y de explicar en una prueba de 3 días. Pesos, umbrales y límites editables cubren el ajuste "sin deploy".
- **Caché de configuración con TTL.** Durante el TTL una réplica seguiría aceptando con un límite viejo, lo que es una regla de riesgo incumplida.
- **Rechazar todo lo que no sea LOW.** Simple, pero rechaza a apostadores legítimos. Los límites reducidos por nivel acotan el riesgo sin bloquear.

## Consecuencias

- Las reglas son predecibles y testeables con tablas de casos; los tests de integración comprueban que bajar un límite afecta a la siguiente `reserve`.
- La calidad del score depende de pesos elegidos a mano: es un punto de partida para calibrar con datos reales.
- El motor es puro, así que puede reutilizarse en el simulador y en los tests sin base de datos.
