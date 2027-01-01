# CK/AR modernization and mismatch resolution

**Disposition — local candidate for staging review. Acceptance remains open.** No migration ran against a live ERP database. The [traceability matrix](FACTORY_TRACEABILITY.md) records the comparison, test scope and remaining checks by requirement. The [operator guide](FACTORY_AND_ORDERS.md) covers company cutover.

## What changed

- The approved route list supersedes the earlier Sinhala summary and older ERP run selectors. Staged production now accepts crushed chips directly into the hopper or pelletizer. Final runs take only hopper-dried chips or available loose pellets. Dried chips must pass through the hopper. Existing transactions remain intact. Stage-specific stock identifiers retain the RM key. No new raw material master is needed for each conversion.
- Sorting keeps the existing strict API rule that pure weight must be below input. Duplicate recovery categories are refused. Garbage is the residual weight. Operators enter approved total recovery values and pure stock receives remaining cost. Confirm any need for 100% pure output before relaxing that rule.
- Manual washing and drying use eligible staff without a placeholder machine. Machine processing checks status and type. Existing effective worker rates, assignment splits, employee earnings, attendance, payroll and their journal integration remain in place. No historical wage changes or default rates were added.
- QC can post in batches. Normal approval increases loose inventory. Confirmed exceptions require permission and a reason and produce either packed units or a linked credit sale, collected separately. Failed units return to Crusher unless Shredder is selected. Packing pellets moves existing weight and value. Loose pellet stock is unavailable for sale.
- Packed holds survive loose dispatch to the extent still needed. Held orders are excluded from actionable shortages. The order workspace separates fulfilment and collection, supports multiple lines, records activity and creates an invoice for each release. Plans for installments do not post money. Receipts can be downloaded. Settlements and reversals reuse the journal engine.
- The [workspace prototype](prototypes/CK-Production-Command-Center-V2%20%286%29.html) was corrected for sorting constraints, method-specific rates, damage valuation and cheque handling. The separate supplied reference remained unchanged (SHA-256 cdb059e80709ca72e0ab65803d33d636b327e0daee85f09dd56e8148aa8b6936). Its sample costs, balances and browser storage have no role in ERP postings.

## Changes to deploy together after approval

Apply prior repository migrations in sequence, then these files under supabase/migrations in timestamp order.

|Migration|Database surface|
|---|---|
|20270101090000_factory_routes.sql|Stage constraint, inventory_watch, factory_rate_methods, factory dispatcher and machine snapshot guards|
|20270101100000_order_controls.sql|Order transitions, holds, activity, installments, workspace, shortages and transactional delivery|
|20270101110000_customer_funds.sql|Private policy, funds and allocation balances, payment linkage, cheque guards and reversals|
|20270101120000_supplier_settlements.sql|New credit purchase tracking, payable view, supplier settlement and reversal guards|

The matrix file keys identify the matching React pages, components, server files and SQL functions. Also ship shared/factoryRoutes.d.ts, src/types/api.ts, src/components/Dialog.tsx, src/components/orderFlow.css, src/pages/inventory.css and src/styles.css. The gateway and routes expose the scoped reads and validated commands through the existing erp_execute boundary. New actions include factory.post rate_method, order.installment, customer.fund and supplier.settle. Existing staff, payroll, attendance and ledger engines stay in service.

## Decisions required before activation

1. **Finance and client** must sign off the proposed liability account, cheque-in-hand treatment, clearing, allocation priority and compensating entries. No company is preauthorized. Verify the active CUSTOMER_ADVANCES credit-normal liability control account with manual posting disabled and confirm CASH, BANK and AR mappings. Only after approval should an authorized database administrator register the company and approval reference in private.customer_funds_policy. The new guard blocks immediate cheque receipts, so deploying without this approval will interrupt cheque collection. Reconcile existing unpresented cheques first.
2. **Proposed behaviour for review** credits cleared advances to a liability. Release cash or bank payments apply first, then available cleared advances in clearance-date order against outstanding receivables. An outstanding invoice must be settled before taking another advance. A clearing advance cheque can cover existing open invoices in date order. Pending cheques post no cash. A bounce reverses allocations and posted amounts, preserving history. Confirm the authority for clearance and bounce actions. A general cleared-advance refund process remains unresolved. Keep affected orders protected from rejection until reconciled.
3. **Payroll and operations** must approve company, method, effective dates and worker arrangements. Map applicable master rates for both Washing and Dryer under each company. No automatic equivalence between machine and manual work is assumed. Missing configuration prevents posting. Confirm machine status, maintenance windows, eligibility and piecework totals against a real shift.
4. **Inventory and finance** must verify physical balances, pending QC, legacy chip stages, packed and loose counts, reservations, previously billed deliveries, AR, AP and trial balance separately for CK and AR. New settlement tracking covers newly tracked named credit purchases and cash or bank settlements. Reconcile prior supplier balances separately without replaying purchases. Events identify source and destination stock and transactions. Pooled company/RM/stage valuation does not provide purchase-lot genealogy after mixing. Confirm any requirement for physical batch attribution before adopting a lot allocation rule.

## Verification and remaining acceptance work

- Local PostgreSQL 17 isolated replay passed all 37 SQL files. Administrative checks used temporary fixture users. The environment used schema-only auth and storage dependencies and omitted the hosted scheduler. Tests 029 and 031 cover holds, linked releases, stage restrictions, mass and value, QC, payments, supplier reversal, journals, company access and replay safety. Two concurrent reservations at one revision left one 500-unit reservation against 700 units, one event and 200 free. The stale writer was rejected. Concurrent production consumption and payment races still need staging exercises.
- npm test -- --maxWorkers=4 passed 401 tests across 68 files. npm run build succeeded with a chunk-size advisory. npm run lint reported 40 warnings and zero errors. Server routes, order flow and workspace tests were expanded. Tests 014, 016 and unrestrictedAccess use deterministic dates or fiscal selection to resolve baseline fixture failures without changing payroll logic.
- Browser smoke tests with fixture data opened order cards, the full-screen profile and advance form at 1350 and 390 pixels. The prototype rate form loaded. Verify live CK and AR role combinations, negative cross-company writes, invoice PDFs, receipt PDFs, end-to-end posting and responsive controls in staging. That earlier profile dialog has since been replaced with a dedicated Sales page. Activity history begins at cutover. Some selectors remain native controls. Complete searchable selector coverage, dashboard and accounting visual parity still need review.

## Staging, recovery and release

1. Verify a restorable backup and compare target migration history and function definitions with 8285908. Check especially for the previously reverted 20261231194243_sales_installment_schedules.sql. Resolve drift before proceeding. Some migrations patch exact existing function text and deliberately stop on a mismatch.
2. Rehearse the ordered migrations, matching API and client in staging. Compare opening totals with the backup and confirm old history is accessible. Check the policy gates above before allowing writes. Staged routing applies to companies using the existing staged production switch. Legacy entry remains available before that switch. Enable separately after reconciliation.
3. For a failed migration, stop the rollout, roll back the failed transaction and reconcile committed versions. If no new transactions exist, validate recovery against the pre-change backup in an isolated restore before switching versions. After new postings, pause affected writes, retain audit records, reconcile each source against movements and journals, and use approved compensating transactions or a reviewed forward correction. Avoid reverting the client alone against incompatible guards. The staged switch and production chain have no automatic undo.
4. Obtain operations, payroll, finance and client acceptance on the remaining items before authorizing production deployment.

## Local application review after the UI changes

After authorization, 33 pending migrations through 20270101120000 were rehearsed with rollback and then committed to local Supabase only. The backup archive was read back before migration. The staged workflow switch and finance approvals remain unchanged. The company overview remains separate from Production.

|Area|Implemented in local application|Remaining comparison and verification|
|---|---|---|
|Production|ProductionCenter.tsx and productionCenter.css provide stage balances, routing, queue and equipment status. Factory.tsx adds process cards, final or pellet selection and pending, completed and recycling inspection views.|Exercise all posting forms with approved company configuration. Legacy history and machine output remain on the same page.|
|Inventory|The active company's material stock table shows store, source, value when available and links to the next workspace. Existing company and shared stock controls remain.|The source represents a pooled item. The prototype's per-lot selection and direct transaction launch are not fully reproduced. Verify populated finished stock and shared access.|
|Sales|Customer orders opens first. Cards combine coverage and invoice balances. Payments separates open invoices, invoice receipts and advance or cheque records. Scoped reads use /order-stages, /order-dues, /order-fund-summary and /sales-receipts.|Verify populated order profiles, PDF output and cleared, reversed and unapplied balances. Summary cards span all periods. The order list retains the fiscal filter.|
|Accounting|Cash and bank, income, expense, net result and receivables use posted balances. Quick entry and journal controls retain finance permissions.|The existing ledger and additional reports remain accessible. Verify financial drilldowns against a reconciled company and review the remaining prototype form differences.|

Shared styles are in src/pages/erpV2.css. Browser checks used the local app at 1400 and 390 px for six main views, plus a desktop and mobile production dashboard check. Local order creation was opened without submitting a transaction. These checks do not attest complete visual or workflow parity.


## Transaction interface replacement

The Production, Inventory and Sales workspaces use `TransactionDialog.tsx` and `transaction.css` for editable transactions, document reviews and confirmations. The left pane holds the form and the right pane previews values, stock effects or warnings. On narrow screens the two panes share a vertical scroll area. SearchSelect keeps the underlying record ID in the native form control. The customer order profile uses the Sales URL with a `profile` order number, so a reload fetches that order within the active company. The `order_id` filter on `GET /order-dues` limits advance previews to the selected order's posted invoices.

The local comparison used the V2 prototype and authenticated CK pages at 1400 and 390 pixels. It covered all three landing views and checks of order creation, the invoice chooser and bulk purchase. No active priced products, orders or material balances were available in that local company. Staged production was off. Populated workflows were exercised in automated tests. Visual approval with populated data and end-to-end posting remain open. Material routing displays pooled item and stage balances because the database does not retain individual source lots after mixing.
