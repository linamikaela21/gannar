# ADR-8 — Vercel + Neon gratis para la demo, AWS como arquitectura de producción

- **Estado:** Aceptada
- **Fecha:** 2026-12-20

## Contexto

La consigna pide una URL pública HTTPS que siga respondiendo si se cae una instancia y que se mantenga accesible hasta la revisión, y deja el despliegue en AWS como opcional. También pide demostrar 1.000 RPS con p99 < 300 ms. La prueba dura 3 días y no había una cuenta de AWS con presupuesto asignado.

## Decisión

- **La demo corre en Vercel Hobby + Neon Free** (región `iad1` / `us-east-1`): HTTPS y despliegue por cada push sin configurar infraestructura, instancias serverless sin estado (si una cae, la siguiente petición la atiende otra) y costo cero mientras dure la revisión.
- **AWS es la arquitectura de producción propuesta** ([diagrama](../diagrams/aws.md), [costos](../aws-costs.md)): Fargate con autoscaling en 2 zonas, RDS Multi-AZ con RDS Proxy, worker permanente, WAF y CloudWatch. Usa la misma imagen del `Dockerfile` y el mismo código: el cambio es de infraestructura, no de diseño.
- **El rendimiento se informa tal como se midió:** el techo en local (~250 req/s en un solo equipo junto a k6) y una corrida corta en producción. No se afirma 1.000 RPS sin haberlo medido.

## Alternativas descartadas

- **Desplegar ya en AWS.** Unos 170 USD/mes como mínimo para la revisión y 1–2 días de infraestructura (VPC, ECS, RDS, ALB, certificados, secretos) que se quitaban a la corrección financiera, que es lo que más pesa y lo único eliminatorio.
- **Una VM sola (Railway, Fly, EC2).** Más barata y con procesos permanentes, pero una sola instancia no cumple "sigue respondiendo si se cae una instancia" y no aporta horizontalidad para medir.
- **Plan pago de Vercel / Neon.** Sube los límites de concurrencia, pero sigue sin worker permanente ni base con failover: mejora números sin cambiar la arquitectura.

## Consecuencias

- **Límites conocidos de la demo:** Neon Free es una sola primaria con poco cómputo; Vercel corre en una región; la liquidación durable depende de `after()` y de un cron externo cada minuto ([ADR-3](0003-durable-settlement-without-worker.md)). Ninguno afecta la consistencia del dinero (todo vive en transacciones de Postgres): afectan latencia y disponibilidad.
- **1.000 RPS no está demostrado en la demo.** Bajo sobrecarga el servicio responde más lento o con `429`/`503` sin efectos, y `verify:ledger` queda en verde. La escala a 1.000 RPS se logra en AWS sumando tareas web (≈ 250 req/s por tarea medido) y con RDS dedicado.
- **"Reiniciar el servicio"** en Vercel equivale a un redeploy o a que una función se recicle: las transacciones en curso se revierten y el proveedor reintenta con la misma respuesta idempotente.
