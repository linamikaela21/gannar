# ADR-9 — Nivel de riesgo persistente del jugador y separación de roles

- **Estado:** Aceptada
- **Fecha:** 2026-12-20

## Contexto

El back office mostraba como "nivel del jugador" el de su última solicitud: un jugador con nueve apuestas sospechosas aparecía LOW después de una apuesta chica, y sus topes volvían a ser completos. Además, cualquier OPERATOR podía publicar reglas de riesgo, y el autor quedaba guardado solo con su nombre visible, que puede cambiar.

## Decisión

- **Nivel del jugador persistente** (`players.risk_level`), actualizado bajo el lock del jugador en cada solicitud: **sube en el acto** con una solicitud más riesgosa y **baja un escalón** recién después de `playerLevelDecaySec` (24 h por defecto, editable y versionado) sin solicitudes de ese nivel.
- **Los topes de cada apuesta usan el nivel más estricto** entre el de la apuesta y el del jugador. El score sigue sin rechazar por sí solo: solo achica topes.
- **Override manual del ADMIN** (subir o bajar, o volver a automático) con motivo obligatorio. Cada cambio queda en `player_level_changes`, append-only, con autor (nombre + `sub` de Auth0) y fecha. Cada decisión guarda el nivel del jugador con el que se tomó.
- **Roles:** OPERATOR ve jugadores, decisiones, métricas y reglas (solo lectura) y corre el simulador. ADMIN además publica versiones de reglas y fija niveles. La API lo aplica (`403`), no solo la UI. Las versiones de reglas guardan el `sub` del autor.

## Alternativas descartadas

- **Nivel = máximo de las últimas N decisiones.** Exige leer decisiones en cada apuesta, un escaneo en el camino caliente; el estado en la fila del jugador cuesta cero lecturas extra.
- **Decaimiento continuo del score.** Más fino, pero difícil de explicar en el back office; "baja un escalón por día sin riesgo" se entiende a simple vista.
- **Aprobación de cuatro ojos para publicar reglas.** Más segura, pero agrega un flujo de estados que la prueba no pide; queda como mejora.

## Consecuencias

- La clasificación del jugador es estable y explicable, y un riesgo detectado no se "lava" con una apuesta chica.
- Un override hacia abajo (p. ej. un jugador verificado) también afloja topes, por eso es solo de ADMIN y siempre auditado.
- La cuenta de Auth0 que use la revisión necesita el rol ADMIN para mostrar la publicación de reglas.
