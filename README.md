# 🚆 Railway Reservation Platform — Distributed Microservices & DevSecOps on AWS EKS

<div align="center">

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5.2-000000?style=for-the-badge&logo=express&logoColor=white)
![React](https://img.shields.io/badge/React-18%20%2B%20Vite%206-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-7.10-2D3748?style=for-the-badge&logo=prisma&logoColor=white)
![Redis](https://img.shields.io/badge/Redis%20Stack-6.2-DC382D?style=for-the-badge&logo=redis&logoColor=white)
![Apache Kafka](https://img.shields.io/badge/Apache%20Kafka-7.5-231F20?style=for-the-badge&logo=apachekafka&logoColor=white)
![Elasticsearch](https://img.shields.io/badge/Elasticsearch-8.12-005571?style=for-the-badge&logo=elasticsearch&logoColor=white)
![Kubernetes](https://img.shields.io/badge/AWS%20EKS%20%2F%20K8s-1.32-326CE5?style=for-the-badge&logo=kubernetes&logoColor=white)
![ArgoCD](https://img.shields.io/badge/ArgoCD-GitOps-EF7B4D?style=for-the-badge&logo=argo&logoColor=white)
![Jenkins](https://img.shields.io/badge/Jenkins-DevSecOps%20CI%2FCD-D24939?style=for-the-badge&logo=jenkins&logoColor=white)
![Terraform](https://img.shields.io/badge/Terraform-IaC-7B42BC?style=for-the-badge&logo=terraform&logoColor=white)

An enterprise-grade, event-driven **IRCTC-scale railway reservation platform** engineered across **9 containerized workloads** (React frontend, API Gateway, and 7 isolated backend microservices) with distributed seat locking, segment-aware inventory, Saga orchestration, Transactional Outbox, Dead-Letter Queues, and an automated **DevSecOps + GitOps pipeline to AWS EKS**.

</div>

---

## 📋 Table of Contents

- [Core Engineering Problems Solved](#-core-engineering-problems-solved)
- [System Architecture](#-system-architecture)
- [Tatkal Booking Saga & Segment Lock Deep-Dive](#-tatkal-booking-saga--segment-lock-deep-dive)
- [Microservices Catalog](#-microservices-catalog)
- [Database-per-Service Architecture](#-database-per-service-architecture)
- [Kafka Event Mesh & Dead-Letter Queues](#-kafka-event-mesh--dead-letter-queues)
- [API Gateway Endpoints Reference](#-api-gateway-endpoints-reference)
- [DevSecOps CI/CD, GitOps & AWS EKS](#-devsecops-cicd-gitops--aws-eks)
- [Local Development Setup](#-local-development-setup)
- [Kubernetes Deployment Guide](#-kubernetes-deployment-guide)
- [Repository Structure](#-repository-structure)
- [Architecture & Engineering Logs](#-architecture--engineering-logs)

---

## 🧠 Core Engineering Problems Solved

At 10:00 AM Tatkal booking spikes, thousands of concurrent users contend for the same coach seats across overlapping journey legs. A single shared database or naive row-level lock collapses under contention or deadlocks. This system addresses each distributed-systems failure mode explicitly:

| Challenge | Engineering Solution | Implementation |
| :--- | :--- | :--- |
| **Simultaneous Seat Contention & Deadlocks** | Atomic all-or-nothing **Redis Lua scripts** (`SET NX EX`) with alphabetically sorted `seatId` keys — either all requested seats lock or previously acquired keys roll back in the same Lua execution. | [`booking-service/src/utils/distributedLock.js`](./booking-service/src/utils/distributedLock.js) |
| **Partial-Route / Segment Bookings** | Same physical seat can be sold for non-overlapping legs (e.g., `NDLS → CNB` and `CNB → HWH`). Interval-overlap checks (`a.fromSeq < b.toSeq && b.fromSeq < a.toSeq`) are guarded by PostgreSQL **`FOR UPDATE NOWAIT`** inside `inventory-service`. | [`inventory-service/prisma/schema.prisma`](./inventory-service/prisma/schema.prisma) |
| **Payment Drops & Ghost Bookings** | Two-phase **Booking Saga** (`HOLD_SEATS → CREATE_PAYMENT → CONFIRM_SEATS → COMPLETE`) persisted step-by-step in `SagaLog`. Failed or expired payments trigger reverse-order compensation to release held seats. | [`booking-service/src/services/saga.service.js`](./booking-service/src/services/saga.service.js) |
| **Dual-Write Database/Kafka Drift** | **Transactional Outbox (`OutboxEvent`)** writes Kafka domain events inside the exact same ACID PostgreSQL transaction as business state transitions; background relays publish with backoff and stamp `publishedAt`. | [`booking-service/prisma/schema.prisma`](./booking-service/prisma/schema.prisma) |
| **Duplicate Clicks & Race Conditions** | **Claim-First Idempotency** (`IdempotencyRecord` written as `IN_PROGRESS` before work begins; unique violation returns `DUPLICATE_IN_PROGRESS` or replays stored response) + **Optimistic CAS Locking** (`version` column check). | [`booking-service/src/services/booking.service.js`](./booking-service/src/services/booking.service.js) |
| **Poison Kafka Messages** | Centralized **`withDLQ`** KafkaJS consumer wrapper retries transient failures up to `DLQ_MAX_RETRIES = 3`, then routes unrecoverable payloads to per-service `dlq.*` topics with diagnostic error headers. | [`shared/utils/dlqHandler.js`](./shared/utils/dlqHandler.js) |
| **Multi-Replica Cron Collisions** | **Database-backed `LeaderLease`** table coordinates booking/lock expiry sweepers across replicas without relying on single-instance Redis locks or leaked session-level PG advisory locks. | [`booking-service/prisma/schema.prisma`](./booking-service/prisma/schema.prisma) |
| **Downstream Cascading Failures** | Per-service **Circuit Breakers** (`CLOSED → OPEN → HALF_OPEN`), fail-open Redis sliding-window rate limiters, and strict gateway timeouts (`60s`). | [`api-gateway/src/services/proxy.js`](./api-gateway/src/services/proxy.js) |
| **Multi-Provider Identity & Session Theft** | Normalized `User` + `AuthProvider` tables support Email/OTP (HMAC digest + Redis TTL) and Google OAuth auto-linking, paired with refresh token rotation bound to SHA-256 device fingerprints. | [`user-service/prisma/schema.prisma`](./user-service/prisma/schema.prisma) |

---

## 🏛️ System Architecture

```mermaid
flowchart TB
    Client["Client Browser (React 18 + Vite + Tailwind + Zustand)"]
    Nginx["Frontend Container (:80 / EKS NodePort :31000)<br/>Static SPA + /api/* Reverse Proxy"]
    Gateway["API Gateway (:4000 / EKS NodePort :31100)<br/>Redis Sliding-Window Rate Limits · JWT Auth · Circuit Breakers"]

    Client --> Nginx -->|/api/*| Gateway

    subgraph Core["Microservices Mesh (Isolated Databases)"]
        UserSvc["User Service (:4001)<br/>OTP · Google OAuth · Token Rotation"]
        AdminSvc["Admin Service (:4002)<br/>Stations · Trains · Routes · Schedules"]
        SearchSvc["Search Service (:4003)<br/>Train Search · Autocomplete"]
        NotifSvc["Notification Service (Worker)<br/>SendGrid HTML Emails"]
        BookingSvc["Booking Service (:4005)<br/>Saga Orchestrator · Lua Locks · Outbox"]
        PaymentSvc["Payment Service (:4006)<br/>Razorpay Adapter · HMAC Webhooks"]
        InventorySvc["Inventory Service (:4007)<br/>Segment Locks · FOR UPDATE NOWAIT"]
    end

    Gateway --> UserSvc
    Gateway --> AdminSvc
    Gateway --> SearchSvc
    Gateway --> BookingSvc
    Gateway --> InventorySvc
    Gateway -->|Webhook| PaymentSvc

    BookingSvc -->|Internal Auth| InventorySvc
    BookingSvc -->|Internal Auth| PaymentSvc

    subgraph Data["Persistence, Cache, Search & Streaming"]
        PG[("PostgreSQL 15<br/>5 Isolated Databases")]
        Redis[("Redis Stack 6.2<br/>Lua Locks · Rate Limits · OTP · Cache")]
        ES[("Elasticsearch 8.12<br/>Denormalized Search & Autocomplete")]
        Kafka[["Apache Kafka 7.5 (Port 9092/9093)<br/>19 Domain & DLQ Topics"]]
    end

    UserSvc --> PG
    AdminSvc --> PG
    BookingSvc --> PG
    PaymentSvc --> PG
    InventorySvc --> PG

    Gateway --> Redis
    UserSvc --> Redis
    BookingSvc --> Redis
    SearchSvc --> Redis

    SearchSvc --> ES

    UserSvc -->|otp / welcome| Kafka
    AdminSvc -->|train / station / route / schedule| Kafka
    InventorySvc -->|seat-availability| Kafka
    BookingSvc -->|confirmed / failed / cancelled| Kafka
    PaymentSvc -->|payment.success / failed| Kafka

    Kafka -->|consume + DLQ| NotifSvc
    Kafka -->|consume + DLQ| SearchSvc
    Kafka -->|consume + DLQ| InventorySvc
    Kafka -->|consume + DLQ| BookingSvc
```

---

## 🔄 Tatkal Booking Saga & Segment Lock Deep-Dive

```mermaid
sequenceDiagram
    autonumber
    actor User as Passenger
    participant GW as API Gateway (:4000)
    participant BS as Booking Service (:4005)
    participant RD as Redis Stack (:6379)
    participant IS as Inventory Service (:4007)
    participant PS as Payment Service (:4006)
    participant K as Apache Kafka
    participant NS as Notification Service

    User->>GW: POST /api/bookings/bookings (JWT + idempotencyKey + seats)
    GW->>GW: Verify JWT -> inject x-user-id + Rate Limit + Circuit Breaker
    GW->>BS: Forward request

    BS->>BS: Claim IdempotencyRecord (IN_PROGRESS)
    BS->>RD: EVAL ACQUIRE_SCRIPT (sorted booking:lock:seat:sched:seat:from:to, NX EX)
    alt Any seat already locked
        RD-->>BS: 0 (Lua atomic rollback of partial keys)
        BS-->>User: 409 Conflict (Seats locked by another user)
    else All seats locked in Redis
        RD-->>BS: 1 (Atomic lock acquired)
        BS->>BS: Persist Booking (PENDING) + SagaLog (HOLD_SEATS)
        BS->>IS: POST /seats/lock (x-internal-service-key + fromSeq/toSeq)
        IS->>IS: BEGIN TX -> SELECT FOR UPDATE NOWAIT + segment overlap check
        IS->>IS: Insert SeatSegmentLock (LOCKED) + OutboxEvent
        IS-->>BS: Seats held (300s hold TTL)

        BS->>PS: POST /orders (Create Razorpay order)
        PS-->>BS: razorpayOrderId returned
        BS-->>User: 201 Created (Booking PAYMENT_PENDING + Razorpay Checkout Details)
    end

    Note over User,PS: User completes payment on Razorpay
    PS->>PS: POST /api/payments/webhooks/razorpay (express.raw + HMAC SHA-256 verification)
    alt Payment Captured
        PS->>K: Publish payment.success
        K->>BS: Consume payment.success
        BS->>IS: POST /seats/confirm (Segment -> BOOKED)
        BS->>BS: CAS update Booking -> CONFIRMED + OutboxEvent
        BS->>K: Outbox Relay -> booking.confirmed
        K->>NS: Send Booking Confirmation Email (SendGrid)
    else Payment Failed or Lock Expired
        PS->>K: Publish payment.failed (or Sweeper LeaderLease detects expiry)
        BS->>IS: Saga Compensate -> POST /seats/unlock
        IS->>IS: Release SeatSegmentLock + Outbox availability update
        BS->>K: booking.failed -> Notification / Search sync
    end
```

### Why Segment-Level Interval Math Matters
Consider a train running `1: NDLS → 2: CNB → 3: PRYJ → 4: HWH`:
- Passenger A books **Seat 12** for `NDLS (1) → CNB (2)` (`[1, 2)`).
- Passenger B simultaneously requests **Seat 12** for `CNB (2) → HWH (4)` (`[2, 4)`).
- Redis lock keys include `:{fromSeq}:{toSeq}` so non-overlapping legs never contend on the same Redis lock key, and PostgreSQL's `SeatSegmentLock` checks overlap using `existing.fromSeq < req.toSeq AND req.fromSeq < existing.toSeq`. Since `existing.fromSeq (1) < req.toSeq (4)` is `true` while `req.fromSeq (2) < existing.toSeq (2)` is `false`, `[1, 2)` and `[2, 4)` **do not overlap** — both passengers seamlessly share Seat 12 across sequential legs, while overlapping legs like `[1, 3)` conflict deterministically under `FOR UPDATE NOWAIT`.

---

## 🧩 Microservices Catalog

| Service | Port (Local / K8s) | Tech & Libraries | Primary Responsibilities | Key Patterns |
| :--- | :--- | :--- | :--- | :--- |
| **`frontend`** | `5173` (dev) / `80` (`NodePort 31000`) | React 18, Vite 6, Tailwind CSS 3, Zustand 5, React Router 6, Axios, Nginx Alpine | Passenger booking UI, station autocomplete, seat layout selection, checkout & auth flows | Multi-stage Docker build, Nginx `/api/` proxy & SPA fallback |
| **`api-gateway`** | `4000` (`NodePort 31100`) | Express 5, Axios, ioredis, JWT | Single ingress perimeter, path routing, JWT verification (`x-user-id`), CORS/Helmet | State-machine Circuit Breakers (`CLOSED`/`OPEN`/`HALF_OPEN`), Redis 3-tier rate limiters, header stripping |
| **`user-service`** | `4001` (`ClusterIP`) | Express 5, Prisma 7, ioredis, bcrypt, `google-auth-library`, KafkaJS | Registration via Email + OTP, Google OAuth 2.0, JWT rotation, profile retrieval | Cache-aside user profiles, HMAC OTP verification, SHA-256 device fingerprint binding |
| **`admin-service`** | `4002` (`ClusterIP`) | Express 5, Prisma 7, KafkaJS | CRUD for Stations, Trains, Seats (`72`-seat coach bays), Routes, Schedules | Atomic nested Prisma transactions, sequence validation (`1..N`), domain event publishing |
| **`search-service`** | `4003` (`ClusterIP`) | Express 5, `@elastic/elasticsearch` 8.19, Redis, Prisma 7, KafkaJS | Train search by O/D stations & date, instant station prefix autocomplete | Event-driven Elasticsearch index sync, Redis caching, Kafka consumer + DLQ |
| **`notification-service`** | Worker (Kafka) | KafkaJS, `@sendgrid/mail`, Winston | Asynchronous email delivery for OTP, onboarding, booking confirmations, & failures | Pure event consumer with branded HTML templates & `withDLQ` error isolation |
| **`booking-service`** | `4005` (`ClusterIP`) | Express 5, Prisma 7, ioredis (Lua), KafkaJS, Axios | End-to-end reservation workflow, passenger manifests, cancellation, expiry sweeping | Redis Lua distributed locks, Saga orchestrator (`SagaLog`), Transactional Outbox, `LeaderLease`, CAS |
| **`payment-service`** | `4006` (`ClusterIP`) | Express 5, Prisma 7, `razorpay`, KafkaJS | Payment order creation, signature verification, webhook ingestion, refunds & audit trail | Gateway adapter pattern, raw-body HMAC SHA-256 webhook verification, internal service key auth |
| **`inventory-service`** | `4007` (`ClusterIP`) | Express 5, Prisma 7, KafkaJS | Source of truth for schedule capacity, per-seat status, & segment locks | PostgreSQL `FOR UPDATE NOWAIT`, `[fromSeq, toSeq)` overlap checks, Transactional Outbox |

---

## 🗄️ Database-per-Service Architecture

All stateful services maintain strict schema & failure isolation using **PostgreSQL 15** (connected via Prisma 7 + `@prisma/adapter-pg`):

```sql
-- Auto-initialized in Kubernetes via k8s/infra/postgres.yaml
CREATE DATABASE user_db;       -- User, AuthProvider (OAuth 1:1 linking)
CREATE DATABASE admin_db;      -- Station, Train, Seat, Route, RouteStation, Schedule
CREATE DATABASE booking_db;    -- Booking, BookingSeat, Passenger, SagaLog, IdempotencyRecord, LeaderLease, OutboxEvent
CREATE DATABASE payment_db;    -- PaymentOrder, Refund, PaymentAuditLog
CREATE DATABASE inventory_db;  -- ScheduleInventory, SeatInventory, RouteStop, SeatSegmentLock, IdempotencyRecord, OutboxEvent
```

### Supporting Data Stores (`docker-compose.yml` & `k8s/infra/`)
- **Redis Stack (`6.2.6-v19`, Port `6379` / Insight `8001`):** Distributed Lua seat locks (`LOCK_TTL_SECONDS=300`), sliding-window rate limits (`INCR` + `PEXPIRE`), OTP TTL digests (`OTP_TTL=300`), refresh token state, and read-through caches.
- **Elasticsearch (`8.12.0`, Port `9200` / Kibana `5601`):** Denormalized train, route-stop, and seat availability documents for low-latency discovery and station autocomplete.
- **Apache Kafka + Zookeeper (`confluentinc/cp-kafka:7.5.0`, Ports `9092` internal / `9093` host / Kafka UI `8080`):** Asynchronous event backbone across all services.

---

## 📡 Kafka Event Mesh & Dead-Letter Queues

All topic names are centrally defined in [`shared/constants/kafka-topics.js`](./shared/constants/kafka-topics.js) to prevent topic drift across services:

| Domain | Topic Name | Producer | Consumers | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Notifications** | `notification.otp-email` | `user-service` | `notification-service` | Send verification OTP emails |
| | `notification.welcome-email` | `user-service` | `notification-service` | Send onboarding welcome emails |
| | `notification.booking-email` | `booking-service` | `notification-service` | Booking status email notifications |
| | `notification.payment-email` | `payment-service` | `notification-service` | Payment receipt & failure notifications |
| **Admin Master Data** | `admin.station-created` / `admin.station-updated` | `admin-service` | `search-service` | Sync station catalog to search index |
| | `admin.train-created` / `admin.train-updated` | `admin-service` | `search-service` | Sync train & seat metadata |
| | `admin.route-created` / `admin.route-updated` | `admin-service` | `search-service` | Sync sequential route stop graphs |
| | `admin.schedule-created` / `admin.schedule-cancelled` | `admin-service` | `search-service`, `inventory-service` | Initialize `ScheduleInventory` & `RouteStop` topology |
| **Inventory** | `inventory.seat-availability-updated` | `inventory-service` | `search-service` | Update real-time seat availability counts |
| **Booking Lifecycle** | `booking.confirmed` | `booking-service` | `notification-service` | Dispatch confirmed e-ticket notification |
| | `booking.cancelled` | `booking-service` | `notification-service` | Dispatch cancellation confirmation |
| | `booking.failed` | `booking-service` | `notification-service` | Notify user on payment failure / expiry |
| **Payments** | `payment.success` | `payment-service` | `booking-service` | Trigger seat confirmation (`CONFIRM_SEATS`) |
| | `payment.failed` | `payment-service` | `booking-service` | Trigger Saga compensation (`HOLD_SEATS` rollback) |
| **Dead-Letter Queues** | `dlq.booking-service`, `dlq.inventory-service`, `dlq.search-service`, `dlq.notification-service` | `withDLQ` Wrapper | Ops / Manual Replay | Captures poison messages after **`DLQ_MAX_RETRIES = 3`** with original topic, partition, offset, timestamp & error headers |

---

## 🔌 API Gateway Endpoints Reference

Base URL: `http://localhost:4000/api` (or `http://<EKS_NODE_IP>:31100/api`)

<details>
<summary><strong>Click to expand complete route table across Auth, Admin, Search, Inventory, Booking, Payment & Health</strong></summary>

### Gateway Observability
| Method | Path | Access | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/gateway/health` | Public | Gateway liveness & status |
| `GET` | `/gateway/circuit-breakers` | Public | Live circuit-breaker state (`CLOSED`/`OPEN`/`HALF_OPEN`) for all 6 proxied services |

### Auth & User (`/users/*` → `user-service:4001`)
| Method | Path | Rate Limit / Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/users/auth/send-otp` | `5 req / 15m` per IP | Sends verification OTP via Kafka |
| `POST` | `/users/auth/verify-otp` | `10 req / 15m` per IP | Verifies OTP & creates verified user |
| `POST` | `/users/auth/login` | `10 req / 15m` per IP | Authenticates credentials; issues JWT + device-bound Refresh Token |
| `GET` / `POST` | `/users/auth/refresh` | `20 req / 15m` per IP | Rotates refresh token & returns fresh access token |
| `POST` | `/users/auth/google`, `/users/auth/google-auth` | `10 req / 15m` per IP | Google OAuth 2.0 ID token verification & account linking |
| `POST` | `/users/auth/logout` | `requireAuth` | Revokes active session |
| `GET` / `PUT` | `/users/user/profile` | `requireAuth` + `combinedRateLimit` | Fetch / update authenticated profile (Redis cache-aside) |

### Admin Operations (`/admins/*` → `admin-service:4002`)
| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` / `GET` | `/admins/stations/station` | `requireAuth` | Create station or search paginated stations |
| `GET` / `PUT` / `DELETE` | `/admins/stations/station/:stationId` | `requireAuth` | Get, update, or delete station |
| `POST` / `GET` | `/admins/trains/train`, `/:trainId` | `requireAuth` | Atomic Train + Seats creation & retrieval |
| `POST` | `/admins/trains/route` | `requireAuth` | Create sequential multi-stop route graph |
| `POST` / `GET` / `PUT` | `/admins/schedules/schedule`, `/:scheduleId` | `requireAuth` | Create, list, or cancel train schedules |

### Discovery & Inventory (`/search/*`, `/inventory/*`)
| Method | Path | Auth / Limit | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/search/trains` | `60 req / 1m` per IP | Search trains between origin & destination on departure date |
| `GET` | `/search/autocomplete` | `120 req / 1m` per IP | Fast station prefix/substring type-ahead via Elasticsearch |
| `GET` | `/inventory/schedules/:scheduleId/availability` | `120 req / 1m` per IP | Summary seat counts for schedule |
| `GET` | `/inventory/schedules/:scheduleId/seats` | `requireAuth` | Detailed berth/seat map & segment lock availability |

### Booking & Payments (`/bookings/*`, `/payments/*`)
| Method | Path | Auth / Limit | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/bookings/bookings` | `requireAuth` + `5 req / 1m` | Initiates Booking Saga (`HOLD_SEATS → CREATE_PAYMENT`) |
| `GET` | `/bookings/bookings`, `/:bookingId` | `requireAuth` | List user bookings or fetch booking + Saga status |
| `POST` | `/bookings/bookings/:bookingId/verify-payment` | `requireAuth` | Client-side Razorpay signature verification fallback |
| `POST` | `/bookings/bookings/:bookingId/cancel` | `requireAuth` | Cancels booking, unlocks seats, & triggers refund |
| `POST` | `/payments/webhooks/razorpay` | Razorpay HMAC | Verifies raw-body signature & publishes `payment.success` / `payment.failed` |

</details>

---

## ⚙️ DevSecOps CI/CD, GitOps & AWS EKS

The repository ships with full **Infrastructure-as-Code (`terraform/`)**, a **split Jenkins CI/CD architecture**, **security scanning at both code and container layers**, and **automated GitOps deployment via ArgoCD on AWS EKS**.

```mermaid
flowchart LR
    subgraph IaC["1. AWS Infrastructure (Terraform)"]
        TF["terraform/ec2.tf<br/>Ubuntu 22.04 t2.large Master & Worker<br/>SG: 22, 8080, 9000, 30000-32767<br/>IAM Profile: Railway-Worker-Admin-Role"]
    end

    subgraph CI["2. Railway-CI (Jenkinsfile)"]
        S1["Git Checkout +<br/>Frontend Build Verification"]
        S2["Trivy FS Scan<br/>(HIGH/CRITICAL)"]
        S3["SonarQube Analysis<br/>+ Quality Gate"]
        S4["OWASP Dependency-Check<br/>(NVD API)"]
        S5["Build 9 Docker Images<br/>(Tag: BUILD_NUMBER + latest)"]
        S6["Trivy Container Scan<br/>(All 9 Images)"]
        S7["Docker Hub Push<br/>(aruhehe/railway-*)"]
        S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7
    end

    subgraph CD["3. GitOps CD (gitops/Jenkinsfile-CD)"]
        D1["sed Patch 9 Tags in<br/>k8s/services/*.yaml"]
        D2["Pre-Flight Tag Verification"]
        D3["Commit & Push to main<br/>with [skip ci] Guard"]
        D1 --> D2 --> D3
    end

    subgraph EKS["4. AWS EKS Runtime (ap-south-1)"]
        Argo["ArgoCD Controller<br/>prune: true · selfHeal: true<br/>Watches k8s/services/"]
        Pods["Kubernetes Namespace: railway<br/>9 App Pods + 5 Infra Pods"]
        Mon["Prometheus + Grafana<br/>kube-prometheus-stack Metrics"]
        Argo --> Pods
        Mon -.->|Scrape Telemetry| Pods
    end

    S7 -->|Trigger Job| D1
    D3 -->|GitHub Webhook / Poll| Argo
```

### Pipeline Highlights & Production Safeguards
1. **Infinite-Loop Prevention:** `gitops/Jenkinsfile-CD` appends `[skip ci]` to manifest bump commits, while Jenkins CI polls ignore `[skip ci]` messages and `k8s/.*` paths — preventing CD pushes from re-triggering CI.
2. **Secret Hygiene with GitOps:** Kubernetes secrets are committed only as [`k8s/secrets.example`](./k8s/secrets.example); live cluster secrets (`k8s/secrets.yaml`, gitignored) are applied directly so ArgoCD `prune: true` / `selfHeal: true` never overwrites production credentials.
3. **Container & Supply-Chain Security:** Every commit passes through **Trivy** (filesystem + 9 built images), **SonarQube** Quality Gate, and **OWASP Dependency-Check** with HTML/XML reports archived as Jenkins build artifacts.

---

## 🛠️ Local Development Setup

### Prerequisites
- **Node.js** `v20+` & **npm** (`v9+` workspaces)
- **Docker Desktop** (with Compose v2)

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/ARPITPRAJAPATI/railway.git
cd railway

# Install root workspace dependencies (gateway, user, admin, search, notification)
npm install

# Install standalone service & frontend dependencies
npm --prefix booking-service install
npm --prefix payment-service install
npm --prefix inventory-service install
npm --prefix frontend install
```

### 2. Boot Infrastructure Stack
Start PostgreSQL 15, pgAdmin 4, Redis Stack 6.2, Zookeeper, Confluent Kafka 7.5, Kafka UI, Elasticsearch 8.12, and Kibana:
```bash
docker compose up -d
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
```

| Tool / UI | URL | Credentials / Details |
| :--- | :--- | :--- |
| **PostgreSQL 15** | `localhost:5432` | `admin` / `irctcpass` |
| **pgAdmin 4** | `http://localhost:8081` | `admin@admin.com` / `admin` |
| **RedisInsight** | `http://localhost:8001` | Connected to Redis (`6379`, password `irctcpass`) |
| **Kafka UI** | `http://localhost:8080` | Cluster `irctc-cluster` (`kafka:9092`, host `localhost:9093`) |
| **Elasticsearch & Kibana** | `http://localhost:9200` / `:5601` | Single-node dev mode (`xpack.security.enabled=false`) |

> **Create Isolated Local Databases:** Ensure `user_db`, `admin_db`, `booking_db`, `payment_db`, and `inventory_db` exist inside PostgreSQL (same SQL list defined in [`k8s/infra/postgres.yaml`](./k8s/infra/postgres.yaml)).

### 3. Configure Environment Variables
Copy the `.env.example` template in each service with an example file and configure `notification-service/.env`:
```bash
for svc in api-gateway user-service admin-service search-service booking-service payment-service inventory-service frontend; do
  cp "$svc/.env.example" "$svc/.env"
done
```
For `notification-service/.env`, set `SENDGRID_API_KEY`, `MAIL_SEND`, `KAFKA_BROKER`, `KAFKA_CLIENT_ID`, and `FRONTEND_URL`, and populate your Google OAuth Client ID and Razorpay test keys in the remaining `.env` files.

### 4. Push/Migrate Prisma Schemas
Run Prisma migrations across all 5 PostgreSQL-backed services:
```bash
for svc in user-service admin-service booking-service payment-service inventory-service; do
  (cd "$svc" && npx prisma generate && npx prisma migrate deploy)
done
```

### 5. Run Services & Seed Sample IRCTC Data
Start the microservices from root (each in its own terminal):
```bash
npm run dev:gateway       # API Gateway       -> :4000
npm run dev:user          # User Service      -> :4001
npm run dev:admin         # Admin Service     -> :4002
npm run dev:search        # Search Service    -> :4003
npm run dev:notification  # Notification Worker (Kafka)
npm run dev:booking       # Booking Service   -> :4005
npm run dev:payment       # Payment Service   -> :4006
npm run dev:inventory     # Inventory Service -> :4007
npm run dev:frontend      # React Vite UI     -> :5173
```

Once services are up, populate 15 Indian Railway stations (`NDLS`, `CNB`, `HWH`, `MMCT`, `MAS`, `SBC`, etc.), 5 express trains (`12301 Howrah Rajdhani`, `12952 Mumbai Tejas Rajdhani`, `22436 Vande Bharat`, etc.) with 72-seat bays, multi-stop routes, and rolling schedules:
```bash
node scripts/seed-railway.js
```

---

## ☸️ Kubernetes Deployment Guide

### 1. Provision CI/CD Infrastructure (Optional Terraform)
```bash
cd terraform
terraform init
terraform apply -var="ssh_allowed_cidr=[\"YOUR_PUBLIC_IP/32\"]"
```

### 2. Apply Core Manifests to EKS (`ap-south-1`)
```bash
kubectl apply -f k8s/namespace.yaml

# Configure live secrets (never commit real secrets.yaml)
cp k8s/secrets.example k8s/secrets.yaml
# Edit k8s/secrets.yaml with production values, then apply:
kubectl apply -f k8s/secrets.yaml

kubectl apply -f k8s/configmap.yaml
kubectl apply -f k8s/infra/
kubectl apply -f k8s/services/
```

### 3. Enable ArgoCD GitOps Sync
```bash
kubectl apply -f k8s/argocd-app.yaml
kubectl get pods -n railway
```

Exposed NodePorts on cluster nodes:
- **Frontend UI:** `http://<EKS_NODE_IP>:31000`
- **API Gateway:** `http://<EKS_NODE_IP>:31100`

---

## 📁 Repository Structure

```text
railway/
├── api-gateway/           # Express 5 proxy, Circuit Breakers, Redis Sliding-Window Rate Limiters
├── user-service/          # Auth lifecycle, OTP, Google OAuth, JWT Rotation, Device Fingerprinting
├── admin-service/         # Stations, Trains/Seats, Multi-stop Routes, Schedules + Kafka events
├── search-service/        # Elasticsearch 8 train search & autocomplete engine + Kafka consumer
├── notification-service/  # Headless Kafka worker + SendGrid transactional HTML templates
├── booking-service/       # Booking Saga, Redis Lua locks, Outbox, LeaderLease, Idempotency, CAS
├── payment-service/       # Razorpay orders, HMAC raw-body webhooks, Refunds & Audit Logs
├── inventory-service/     # Segment seat locks ([fromSeq, toSeq)), FOR UPDATE NOWAIT, Outbox
├── frontend/              # React 18 + Vite 6 + Tailwind CSS UI + Nginx reverse proxy
├── shared/                # Centralized Kafka topic constants & reusable withDLQ consumer handler
├── k8s/                   # Namespace, ConfigMap, secrets.example, infra/, services/, argocd-app.yaml
├── terraform/             # AWS EC2 Master/Worker IaC, Security Groups & Worker IAM Role
├── gitops/                # Jenkinsfile-CD (K8s tag updates + [skip ci] commit & push)
├── scripts/               # seed-railway.js realistic IRCTC network seed data script
├── md/                    # In-depth architectural documentation (booking-flow.md, LEARNINGS.md)
├── Jenkinsfile            # 10-stage DevSecOps CI pipeline (Trivy, SonarQube, OWASP, 9x Docker)
├── docker-compose.yml     # Local Postgres, pgAdmin, Redis Stack, Kafka, Zookeeper, Kafka UI, ES, Kibana
└── package.json           # Root workspace scripts & orchestrations
```

---

## 📚 Architecture & Engineering Logs

- **[`md/booking-flow.md`](./md/booking-flow.md)** — Deep technical walkthrough of Booking Saga transitions, Redis Lua locking, segment interval math, webhook verification, and expiry recovery.
- **[`md/LEARNINGS.md`](./md/LEARNINGS.md)** — File-by-file microservices architecture notes and engineering decisions.

---

<div align="center">

**ISC License** · Built & Maintained by [**Arpit Prajapati**](https://github.com/ARPITPRAJAPATI)

</div>
