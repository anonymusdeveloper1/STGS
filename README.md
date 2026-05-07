# Scientific Travel Grant System MVP

Full-stack MVP for the STGS SRS project. The repository is split into:

```text
backend/   Node.js, Express, TypeScript, Prisma
frontend/  React, TypeScript, Vite
docker-compose.yml
```

## Requirements

- Node.js 20 or newer
- npm
- Docker Desktop or another Docker Compose runtime

## Local Setup

Start PostgreSQL:

```bash
docker compose up -d
```

Configure backend environment:

```bash
cd backend
copy .env.example .env
```

Install dependencies if needed:

```bash
npm install
```

Create the database schema and seed demo data:

```bash
npm run prisma:migrate -- --name init
npm run prisma:seed
```

Run the backend:

```bash
npm run dev
```

In a second terminal, run the frontend:

```bash
cd frontend
npm install
npm run dev
```

PostgreSQL is exposed on local port `5433` to avoid conflicts with any existing local database.

Open the app at:

```text
http://localhost:5173
```

## Demo Accounts

All demo accounts use this password:

```text
password123
```

```text
applicant@stgs.local
reviewer@stgs.local
finance@stgs.local
admin@stgs.local
```

## MVP Workflow

1. Login as Applicant and create a grant application.
2. Upload `INVITATION`, `CONFERENCE_INFO`, and `COST_ESTIMATE`.
3. Submit the application.
4. Upload `TRAVEL_ORDER`.
5. Login as Reviewer or Admin and approve the application.
6. Login as Finance or Admin and record the advance payment.
7. Login as Applicant and upload `PROOF_OF_ATTENDANCE`.
8. Submit the expense report.
9. Login as Finance or Admin and verify expenses.
10. Calculate the settlement.
11. Confirm payment.

## Useful Commands

Backend:

```bash
npm run build
npm test
npm run prisma:generate
npm run prisma:migrate -- --name init
npm run prisma:seed
npm run dev
```

Frontend:

```bash
npm run build
npm run dev
```

## Notes

- Uploaded documents are stored under `backend/uploads/`.
- Email delivery is represented by notification records and backend console output.
- Per-diem formulas and legal deadline exception handling remain placeholders because the SRS marks the exact rules as TBD.
