# CBT Backend — Native Setup Guide (No Docker)

## Prerequisites
- **Node.js** 20+ LTS (verified on v22)
- **PostgreSQL 16** (native installation)
- **Redis 7** (native installation)

---

## 1. Native PostgreSQL 16 Setup
1. Create the database and user:
   ```sql
   CREATE DATABASE cbt_db;
   ```
2. Verify `DATABASE_URL` in `.env`:
   ```env
   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/cbt_db
   ```

## 2. Native Redis 7 Setup (Required for BullMQ)
BullMQ requires Redis to **never evict keys** and to **persist delayed jobs** across restarts.

In your `redis.conf` (or Windows Redis / Memurai / WSL Redis config), set:
```conf
maxmemory-policy noeviction
appendonly yes
```
Verify with `redis-cli`:
```bash
redis-cli CONFIG GET maxmemory-policy
redis-cli CONFIG GET appendonly
```

## 3. Install Dependencies & Initialize Database
```bash
cp .env.example .env
npm install
npm run db:generate
npm run db:reset
npm run db:seed
```

## 4. Run API & Workers
Start in two separate terminals:
```bash
# Terminal 1: Fastify HTTP API
npm run dev

# Terminal 2: BullMQ Background Workers (auto-submit, grading, ranking)
npm run worker:dev
```

## 5. Run Tests & Typecheck
```bash
npm run typecheck
npm test
```
