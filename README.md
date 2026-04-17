# cache-test — People Directory Demo

A full-stack demo simulating an **async event-driven microservice** pattern.

## Architecture

```
frontend/   ← Angular 21 SPA (port 4200)
backend/    ← Node.js / Express mock microservice (port 3000)
```

### How the async pattern works

| Step | What happens |
|------|-------------|
| 1 | UI sends a `POST / PUT / DELETE` to the backend |
| 2 | Backend returns **202 Accepted** immediately |
| 3 | Backend schedules the actual operation after a configurable delay (default **3 s**) |
| 4 | UI shows the record as **pending** (dimmed with a spinner) |
| 5 | After ~3.5 s the UI re-fetches the list to confirm the ground truth |

The UI is **not** notified by the server — it must poll/refresh to see confirmed state. This is intentional.

---

## Running locally

### 1 — Backend

```bash
cd backend
npm install
npm start
# or: PROCESSING_DELAY_MS=5000 node server.js  (custom delay)
```

Backend runs on **http://localhost:3000**

### 2 — Frontend

```bash
cd frontend
npm install
ng serve
```

Frontend runs on **http://localhost:4200**

---

## Backend API

| Method | Path | Response | Effect |
|--------|------|----------|--------|
| `GET` | `/people` | `200` — array of people | Immediate |
| `POST` | `/people` | `202` — `{ message, person }` | Creates after delay |
| `PUT` | `/people/:id` | `202` — `{ message, id }` | Updates after delay |
| `DELETE` | `/people/:id` | `202` — `{ message, id }` | Deletes after delay |

### Person shape

```json
{
  "id": "uuid",
  "firstName": "Alice",
  "lastName": "Johnson",
  "email": "alice@example.com",
  "phone": "+1 555-0101",
  "age": 32,
  "occupation": "Software Engineer",
  "city": "San Francisco"
}
```

### Configuring the delay

Set the `PROCESSING_DELAY_MS` environment variable before starting the backend:

```bash
PROCESSING_DELAY_MS=10000 node server.js   # 10 second delay
```
