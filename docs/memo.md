# Memo para la revisión

## Diagrama de conexiones ([architecture.md](diagrams/architecture.md))

> Hay tres tipos de cliente. **El proveedor** llama a la API de apuestas (`reserve`, `debit`, `settle`, `cancel`) con una API key. **El jugador** usa el front, que habla con un backend propio (BFF) con cookie de sesión firmada y límite por IP. **El operador** entra al back office con login de Auth0 y un rol.
>
> Todo eso vive en **una sola app Next.js en Vercel**, y todas las rutas usan el **mismo código de negocio**. `packages/core` es la lógica pura: dinero en centavos, estados de la apuesta y motor de riesgo. `packages/db` son los casos de uso con transacciones. El front del jugador no tiene un atajo: pasa por las mismas reglas que el proveedor.
>
> La **única fuente de verdad es Postgres (Neon)**: saldos, ledger inmodificable, claves de idempotencia, contadores de exposición, versiones de reglas, decisiones y cola de liquidaciones. Las instancias web no guardan nada en memoria, por eso si una se cae, otra sigue igual.
>
> Las liquidaciones las procesan `after()`, el **cron externo** cada minuto o el **worker** en local. Los tres ejecutan el mismo código y no pueden pagar dos veces, porque cada resultado se revalida bajo lock. El back office se actualiza por **polling cada 2,5 s**, sin WebSockets, porque Vercel no mantiene conexiones abiertas.

## Diagrama de AWS ([aws.md](diagrams/aws.md)): qué hace cada pieza

| Pieza                       | Qué hace                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Route 53**                | DNS: traduce el dominio a la dirección del balanceador                                                                                             |
| **AWS WAF**                 | Firewall: corta abuso antes de llegar a la app (límite por IP, ataques conocidos)                                                                  |
| **ALB** (Load Balancer)     | Recibe HTTPS (certificado de ACM), reparte el tráfico entre las tareas web y saca de rotación las que fallan `/api/health`                         |
| **VPC, 2 zonas**            | Red privada repartida en dos datacenters: si se cae uno, sigue el otro                                                                             |
| **ECS Fargate: web**        | La misma app en contenedores, ≥ 2 copias en 2 zonas. **Autoscaling por CPU**: más tráfico, más copias. Así se llega a 1.000 RPS                    |
| **ECS Fargate: worker**     | El worker permanente de liquidaciones y expiraciones; reemplaza `after()` + cron. Si se cae, ECS lo reinicia y el lease devuelve el trabajo        |
| **RDS Proxy**               | Concentra las conexiones a la base. Si el autoscaling sube a 10 tareas con 20 conexiones cada una, la base no se ahoga; además acelera el failover |
| **RDS PostgreSQL Multi-AZ** | La base, con una **copia síncrona en otra zona**. Si cae la principal, la copia toma su lugar en 1–2 min sin perder transacciones confirmadas      |
| **NAT Gateway**             | Deja que las tareas privadas salgan a internet (para hablar con Auth0) sin quedar expuestas                                                        |
| **Secrets Manager**         | Guarda la URL de la base, el hash de la API key y los secretos de Auth0; se rotan sin redeploy                                                     |
| **CloudWatch**              | Logs JSON, métricas y alarmas (health degradado, cola creciendo, errores 5xx)                                                                      |
| **ECR**                     | Registro de la imagen Docker que corren web y worker                                                                                               |

**La idea en una frase:** es la misma app y la misma imagen, sin cambiar código. AWS agrega lo que Vercel + Neon Free no tienen: escalar horizontalmente, una base con failover, un worker permanente y alarmas. Cuesta ≈ 915 USD/mes en producción.

## Decisiones importantes (resumen para defender)

1. **Postgres como única fuente de verdad**, sin Redis: el dinero y los límites se deciden en una transacción, así no hay dos sistemas que puedan quedar en desacuerdo.
2. **Idempotencia en la misma transacción que el movimiento:** un reintento devuelve la respuesta guardada, y el mismo `reserveId` con otro contenido da 409.
3. **Ledger inmodificable:** un trigger impide editar o borrar. `verify:ledger` recalcula todos los saldos desde cero.
4. **El score no rechaza: achica los topes.** Una señal mal calibrada nunca afloja un límite; los límites duros siempre se aplican.
5. **Contadores de exposición fragmentados:** muchas apuestas al mismo evento no se bloquean entre sí, y el tope nunca se supera.
6. **Reglas versionadas sin deploy:** cada decisión guarda la versión de reglas con la que se tomó, así se puede reconstruir.
7. **Liquidaciones durables:** primero se guarda el resultado y después se responde 202. Si el `settle` llega antes del `debit`, espera.
8. **Sin reset de la demo**, para no romper el ledger.
9. **Vercel + Neon gratis para la demo y AWS como propuesta de producción**, con lo que no se llegó a demostrar dicho honestamente: **para la demo no se llegó a cumplir 1.000 RPS**. Techo medido: ~250 req/s en local y ~200 RPS en producción (a 300 RPS Neon Free se satura y responde `503`); el ledger quedó consistente en todas las corridas.
