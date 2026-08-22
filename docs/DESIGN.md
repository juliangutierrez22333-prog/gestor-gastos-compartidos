# Diseño del sistema

Documento de diseño previo a la implementación. Registra las decisiones técnicas y sus
alternativas consideradas.

## 1. Arquitectura general

Monorepo con `client/` (React SPA) y `server/` (API REST en Express). Se eligió monorepo sobre
repositorios separados para simplificar la revisión del proyecto y compartir tipos TypeScript
entre frontend y backend.

El backend usa arquitectura en capas:

```
routes → controllers → services → repositories → SQLite
```

- **routes**: mapean URLs y verbos HTTP a controllers. Sin lógica.
- **controllers**: parsean el request, invocan servicios, arman la respuesta HTTP.
- **services**: lógica de negocio pura (validaciones de dominio, algoritmo de balances).
  No conocen Express ni SQL, por lo que se testean de forma aislada.
- **repositories**: única capa que ejecuta SQL. Migrar de SQLite a PostgreSQL solo
  requiere tocar esta capa.

## 2. Modelo de datos

```
users:          id, email (unique), password_hash, name, created_at
groups:         id, name, created_by → users, created_at
group_members:  group_id → groups, user_id → users, joined_at   (PK compuesta, N:M)
expenses:       id, group_id → groups, paid_by → users, description,
                amount_cents, expense_date, created_at
expense_splits: expense_id → expenses, user_id → users, amount_cents  (PK compuesta)
settlements:    id, group_id → groups, from_user → users, to_user → users,
                amount_cents, created_at
```

### Decisiones

**Dinero como enteros en centavos.** Los floats acumulan errores de redondeo
(`0.1 + 0.2 !== 0.3`) y SQLite no tiene un tipo DECIMAL real. Todos los montos se guardan
como enteros en la unidad mínima ($150.50 → `15050`), el mismo enfoque que usa Stripe.

**Splits con montos explícitos.** `expense_splits` guarda el monto exacto que le corresponde
a cada participante en lugar de recalcular "monto / N" al vuelo. Esto soporta divisiones
desiguales y deja registrado quién absorbe el centavo sobrante cuando la división no es exacta.
Invariante validada en el servicio: `SUM(splits.amount_cents) === expense.amount_cents`.

**Balances calculados, no almacenados.** No existe tabla `balances`: se derivan de
`expenses + expense_splits + settlements` en cada consulta. Una tabla de balances duplicaría
información y podría quedar inconsistente; a esta escala el cálculo al vuelo es instantáneo.
Si el volumen creciera, se agregaría caché por grupo con invalidación al escribir.

**Settlements como tabla propia.** Un pago entre dos personas es conceptualmente distinto de
un gasto compartido; modelarlo como "gasto especial" complicaría el algoritmo de balances.

## 3. API REST

Autenticación stateless con JWT (header `Authorization: Bearer <token>`). Contraseñas
hasheadas con bcrypt. Trade-off conocido: un JWT no puede revocarse antes de expirar; se
mitiga con expiración corta.

```
POST   /api/auth/register              { email, name, password }
POST   /api/auth/login                 { email, password } → { token }
GET    /api/auth/me

POST   /api/groups                     { name }
GET    /api/groups
GET    /api/groups/:id
POST   /api/groups/:id/members         { email }
DELETE /api/groups/:id/members/:userId

POST   /api/groups/:id/expenses        { description, amountCents, paidBy, expenseDate?,
                                          splits | splitAmong }
GET    /api/groups/:id/expenses
DELETE /api/groups/:id/expenses/:expenseId

GET    /api/groups/:id/balances        → { balances, suggestedSettlements }
POST   /api/groups/:id/settlements     { toUser, amountCents }  (fromUser = quien pide)
GET    /api/groups/:id/settlements
```

Autorización transversal (middleware): solo los miembros de un grupo acceden a sus recursos.

Endurecimiento HTTP: `helmet` para headers de seguridad y `express-rate-limit` sobre
register/login (20 intentos / 15 min por IP) — la superficie de fuerza bruta. `/me` queda
fuera del límite porque la SPA lo consulta en cada carga. En producción el build del cliente
se sirve desde el propio Express (`CLIENT_DIST`), con fallback de SPA a `index.html` para las
rutas que resuelve React Router.

Al crear un gasto se indica exactamente una forma de dividirlo: `splits` (lista explícita de
`{ userId, amountCents }`, debe sumar el monto) o `splitAmong` (lista de userIds; el servidor
divide en partes iguales). La regla del redondeo vive en el servidor: los primeros
`monto % n` participantes en orden ascendente de userId absorben un centavo extra, de forma
determinista. Si la calculara cada cliente, dos clientes podrían repartir distinto el mismo
gasto.

## 4. Algoritmo de simplificación de deudas

1. Calcular el balance neto de cada miembro: `pagado − consumido + pagos_enviados − pagos_recibidos`.
   (Enviar un pago salda deuda propia: sube el balance del emisor y baja el del receptor.)
   La suma de todos los balances es siempre 0.
2. Algoritmo greedy: emparejar repetidamente al mayor deudor con el mayor acreedor y saldar
   el mínimo de los dos montos.

Garantiza a lo sumo `N − 1` transacciones para `N` miembros. Minimizar el número absoluto de
transacciones es NP-difícil (equivale a particionar en subconjuntos de suma cero); el greedy
es el estándar práctico y el que usan las apps reales.

## 5. Frontend

SPA en React + TypeScript (Vite), organizada por dominios (`features/auth`, `features/groups`)
en lugar de la división técnica `pages/` + `components/`: todo lo relacionado a un dominio
vive junto.

**Acceso a la API.** Un único wrapper tipado sobre `fetch` (`api/client.ts`) concentra token,
headers y parseo de errores; ningún componente llama a `fetch` directamente. Sin axios ni
librerías de estado: para esta escala, contexto de React + hooks es suficiente y muestra los
fundamentos.

**Dev sin CORS.** El cliente usa URLs relativas (`/api/...`) y el proxy de Vite reenvía al
backend en el puerto 3001: el navegador ve un solo origen. En producción, el build estático
puede servirse desde el propio Express con el mismo efecto.

**Token en localStorage — trade-off documentado.** Alternativas: (a) memoria — máxima
seguridad frente a XSS pero la sesión muere con cada F5; (b) cookie httpOnly — inaccesible
para JS (mejor contra XSS) pero exige protección CSRF y complica el desarrollo con orígenes
separados; (c) localStorage — sobrevive recargas y es simple, a costa de que un XSS exitoso
podría leerlo. Se eligió (c) con mitigaciones: React escapa el contenido por defecto (el
vector XSS principal está cerrado), el token expira a las 2 horas y no se guarda ningún otro
dato sensible. En una app bancaria la respuesta sería (b).

## 6. Fases de construcción

| Fase | Alcance                                            |
| ---- | -------------------------------------------------- |
| 0    | Setup: monorepo, TS estricto, ESLint + Prettier    |
| 1    | Esquema de BD, migraciones, registro/login con JWT |
| 2    | Grupos y miembros (API + tests)                    |
| 3    | Gastos con splits y validaciones                   |
| 4    | Algoritmo de balances + tests unitarios            |
| 5    | Frontend: auth y grupos                            |
| 6    | Frontend: gastos y balances                        |
| 7    | Manejo de errores, CI, deploy, README final        |

Decisiones de alcance: se parte con división en partes iguales (el modelo ya soporta montos
personalizados para una fase futura) y con SQL escrito a mano en lugar de un ORM, para
mantener visibilidad total sobre las consultas.

**Advisory aceptado en react-router (GHSA-qwww-vcr4-c8h2).** `npm audit` reporta un CVE alto
sin versión parcheada a la fecha (2026-07): un bypass CSRF que afecta exclusivamente al modo
RSC/server actions de React Router. Esta app usa React Router como SPA pura (`BrowserRouter`,
sin SSR ni server actions), por lo que el vector no existe aquí. La alternativa que propone
`npm audit fix --force` (bajar a 7.11.0) introduciría 14 advisories reales ya parcheados en
7.18.1. Decisión: permanecer en 7.18.1 y revisar el advisory al actualizar dependencias.

**Driver de SQLite: `node:sqlite` (módulo integrado de Node >= 22.5).** La opción inicial era
`better-sqlite3`, pero es un módulo nativo que requiere binarios precompilados o una toolchain
de compilación (Python + build tools) cuando no hay prebuild para la versión de Node. El módulo
integrado ofrece la misma API síncrona de statements preparados, elimina la dependencia y
habilita las foreign keys por defecto. El trade-off: es más reciente y tiene menos ecosistema
alrededor, pero para este proyecto la superficie usada (prepare/run/get/all/exec) es idéntica.

**Migración a PostgreSQL (supera la decisión anterior).** SQLite guarda la base en un archivo
del disco local. En las plataformas de despliegue gratuitas ese disco es efímero: cada redeploy
borraba todos los datos. La base pasó a PostgreSQL gestionado (Neon o Supabase), que es el
motivo por el que el driver integrado dejó de servir.

El costo real fue mayor que "cambiar la capa de repositorios". `node:sqlite` expone una API
**síncrona** y `pg` es **asíncrono**, así que el cambio se propagó por todas las capas: los
cuatro repositorios, los cinco servicios, los cuatro controladores y el middleware de membresía
pasaron a `async`. Vale como corrección al README anterior: una arquitectura en capas aísla el
*dialecto* de SQL, pero no aísla el *modelo de ejecución* del driver.

Detalles que la traducción del esquema obligó a resolver:

- `INTEGER PRIMARY KEY AUTOINCREMENT` → `integer GENERATED ALWAYS AS IDENTITY`, y el
  `lastInsertRowid` seguido de un `SELECT` se reemplazó por `INSERT ... RETURNING *`.
- `COLLATE NOCASE` no existe en Postgres. La unicidad case-insensitive del email pasó a un
  índice único sobre `lower(email)`, y las búsquedas usan `lower()` para poder aprovecharlo.
- `STRICT` se elimina: Postgres ya es estricto con los tipos.
- Las marcas de tiempo pasaron a `timestamptz` y las fechas de gasto a `date`. Para no cambiar
  el formato que la API venía exponiendo, `connection.ts` registra dos type parsers de `pg`:
  las primeras se serializan como ISO 8601 en UTC y las segundas se dejan como el
  `YYYY-MM-DD` crudo (convertirlas a `Date` las correría un día según el huso del servidor).
- Las transacciones ahora toman un **cliente dedicado** del pool. Emitir `BEGIN` sobre el pool
  sería un error silencioso: cada consulta puede salir por una conexión distinta, así que el
  `INSERT` quedaría fuera de la transacción y el `ROLLBACK` no lo desharía.

Las migraciones corren al arrancar, serializadas con `pg_advisory_lock` para que dos instancias
solapadas durante un redeploy no intenten crear las mismas tablas a la vez. El lock se libera
de forma explícita: `release()` devuelve la conexión al pool sin cerrarla, y un lock de sesión
sin soltar dejaría bloqueadas para siempre las migraciones de cualquier otra instancia.

**Identidad por teléfono (migración 5).** Hasta acá la identidad era el email y toda cuenta
tenía contraseña. El bot de WhatsApp suma gente que solo existe como número, así que `email` y
`password_hash` pasaron a ser nulables y se agregó `phone` con índice único. Dos `CHECK`
sostienen la invariante: toda fila necesita al menos un identificador (email o teléfono), y
toda cuenta con email necesita contraseña, porque un login sin hash contra el que comparar
sería una cuenta imposible de usar.

Estas cuentas cargan gastos y aparecen en los balances, pero no entran a la web: no tienen
credenciales. La alternativa —registro completo por teléfono, con verificación por SMS— es una
decisión de producto más grande y quedó fuera. El teléfono **no** se expone en el DTO de
miembros de grupo: sería filtrarle el número de cada uno al resto del grupo.

Vale notar que la seguridad no baja. Twilio ya verificó que la persona controla ese número,
que es más de lo que la app verifica hoy de un email: nunca se comprobó que existiera.

**Códigos de invitación (migración 6).** Códigos de 8 caracteres sobre un alfabeto de 32 sin
`I`, `L`, `O`, `0` ni `1`, porque se dictan por voz o se copian a mano desde un chat. Son 40
bits de entropía y vencen a los 7 días. Se generan con `randomInt` de `node:crypto` y no con
`Math.random()`: acá el código es una credencial. Son reutilizables hasta que vencen, que es
como la gente los usa en la práctica —se comparten en el chat del grupo—, y el control de
quién entra queda en el vencimiento. La colisión la arbitra el índice único, con reintento.

**Autenticación de servicio.** El bot corre en su propio repo y su propio deploy, así que no
puede llamar a `ExpenseService.createExpense()` en memoria: tiene que pegarle a la API. Pero
`POST /api/groups/:id/expenses` exige un JWT de usuario, y el bot actúa en nombre de alguien
que nunca inició sesión y que ni siquiera tiene contraseña.

La solución es una clave compartida (`SERVICE_API_KEY`) que habilita dos endpoints mínimos:
`/api/service/link` canjea un código y devuelve la cuenta vinculada, y `/api/service/tokens`
emite un JWT acotado a un usuario. Con ese token el bot usa **los mismos endpoints que la
web**, con la misma autorización —incluido el chequeo de membresía— en lugar de tener un
camino paralelo para guardar gastos. Es lo que evita que la lógica de negocio se duplique
entre los dos repos.

Detalles que importan: la clave se compara con `timingSafeEqual` y no con `===`, que cortaría
en el primer byte distinto y la filtraría carácter por carácter midiendo tiempos de respuesta.
Y si `SERVICE_API_KEY` no está configurada, el router directamente no se monta: sin bot
desplegado no hay razón para exponer esa superficie, y una variable vacía por descuido no debe
dejarla abierta.

**Aislamiento de los tests.** Postgres no tiene equivalente al `:memory:` de SQLite, que daba
una base nueva y gratis por test. El reemplazo es un esquema por archivo de test: se crea al
empezar, las migraciones arman las tablas adentro y se borra con `DROP SCHEMA ... CASCADE` al
terminar. Entre test y test alcanza con `TRUNCATE ... RESTART IDENTITY CASCADE`, porque volver
a correr las migraciones en cada uno serían cuatro transacciones de DDL contra una base remota.
