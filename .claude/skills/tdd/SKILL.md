---
name: tdd
description: Aplica desarrollo guiado por pruebas (Red-Green-Refactor) en todo plan e implementación. Úsala SIEMPRE que vayas a planificar o escribir código de producción: nuevas funciones, endpoints, esquemas, componentes, cambios de lógica o corrección de bugs, aunque el usuario no mencione "TDD" ni "tests". También al redactar un plan (plan mode): cada paso del plan debe seguir este ciclo.
---

# Flujo TDD obligatorio

Este proyecto se desarrolla con TDD. El test escrito primero sirve de especificación: si no falla antes de implementar, no demuestra nada.

## En los planes

Cuando redactes un plan, organiza cada unidad de trabajo como un ciclo:

- **RED:** qué test se escribe (archivo `*.test.ts`, caso concreto) y por qué debería fallar.
- **GREEN:** el cambio mínimo de código de producción para que pase.
- **REFACTOR:** limpieza prevista, si la hay.

Termina el plan con el paso de verificación final. No agrupes "escribir tests" al final del plan: los tests van antes del código, ciclo a ciclo.

## Al implementar

1. **RED (test que falla):** escribe únicamente el test del comportamiento pedido y ejecútalo (`npx vitest run <archivo>`) para confirmar que falla por la razón esperada (aserción, no un error de import o de sintaxis). No escribas código de producción en este paso.
2. **GREEN (código mínimo):** escribe solo el código necesario para que el test pase y vuelve a correr los tests.
3. **REFACTOR (limpieza):** mejora nombres, estructura o duplicación manteniendo todos los tests en verde.
4. **Verificación:** ejecuta la suite del proyecto (`npm run test:unit`, `npm run test:int` si tocaste la base de datos, o `npm run check` para todo) y muestra el resultado real antes de dar la tarea por terminada.

Para un bug: primero un test que reproduzca el fallo, y luego el arreglo.
