# Production Master

[Before](before.png) · [Machines](machines.png) · [820px](machines-820.png) · [390px](machines-390.png) · [Products](products.png)

## Relationships

```mermaid
erDiagram
  COMPANY ||--o{ MACHINE : owns
  MACHINE ||--o{ MACHINE_EVENT : records
  MACHINE_EVENT o|--o{ MACHINE_EVENT : resolves
  COMPANY ||--o{ PRODUCT : owns
  MACHINE o|--o{ PRODUCTION_RUN : assigned
  MACHINE o|--o{ CONVERSION : assigned
  EMPLOYEE o|--o{ PRODUCTION_RUN : operates
  PRODUCT ||--o{ PRODUCTION_RUN : output
```

## Machine lifecycle

```mermaid
stateDiagram-v2
 Active --> Breakdown : open incident
 Breakdown --> Breakdown : resolve one of several
 Breakdown --> Active : resolve last incident
```

1. In Machines, [register a machine](form.png) with its company and identifying details. Record a [breakdown](breakdown.png). Resolve the corresponding incident and inspect [history](history.png). Service costs are operational records. Finance posting remains a separate action.
2. In Products, [enter the configuration](product-form.png), save and [check the catalogue](products-saved.png). Check reversed dimensions for duplicates. Deactivate obsolete entries to retain references.
3. Select an active machine and employee during production. Check the saved snapshot and the input and output stock movements. Review corrections against the original run.

The API uses company-scoped /machines, /machine-events, /machine-postings and product records. Production writes require production.write. Check membership and read permissions in the target company before testing image access and historical reports.

## Upgrade and recovery

Run [preflight](preflight.sql) read-only against a staging copy. Record duplicate groups and review legacy names with the client. The local duplicate fixture retained both rows and reported one group. Missing historical classifications require manual review.

Back up the database and image store, verify restore in isolation, then apply pending migrations in timestamp order including 20261229120000_production_master.sql. Release the API and UI together. Check company isolation, images, history and stock totals. On failure pause writes, restore compatible application builds and preserve new history. Apply a forward repair after reconciliation. Use an isolated backup restore to investigate discrepancies.

Local PostgreSQL checks covered parallel numbering, competing duplicate inserts, multiple open incidents, concurrent resolutions, inactive and foreign references, production stock changes and corrections. The synthetic history PDF spanned four pages for 70 service rows. Confirm legacy mappings, cost posting policy and acceptance with the client before rollout.
