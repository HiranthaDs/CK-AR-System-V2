# CK/AR factory requirements and verification

The client's consolidated response supersedes the earlier nine-section Sinhala workflow. Rows 1–14 are paraphrases of the original requirements, 15 is the later client clarification and 16–24 are subsequent system requirements. The earlier narrative covers stores and setup (§1, §4, §9), purchases and sorting (§2), transformations and production (§3, §5), inspection (§6), sale and packing (§7–8). Its extra direct routes are withdrawn. The client expressly retained both hopper paths. See the [resolution and release report](MODERNIZATION_REPORT.md) for approval gates and scope of verification.

The ERP and HTML columns describe the comparison **before** changes at ERP commit 8285908 and the supplied V2 reference. Status classifies that baseline. Results describe the candidate. F = Fully implemented, P = Partially implemented, M = Missing, I = Incorrect, C = Conflicting business rule, Q = Requires client clarification. B = release blocker, H = high, N = normal impact if the check fails. A passing local test covers its stated scenario only.

## Evidence key

- R covers shared/factoryRoutes.js, server/routes.js, server/validation.js, server/gateway.js and public.erp_execute. The API reads company-scoped stock and SQL rechecks under transaction controls.
- F covers src/components/{Factory,MachineMaster,MaterialFlow}.tsx, src/pages/ProductionPage.tsx and 20270101090000_factory_routes.sql including private.perform_before_delivery, private.snapshot_machine, factory_bin and factory_qc.
- I covers src/pages/InventoryPage.tsx, src/components/Fulfilment.tsx, inventory_watch, finished_packing and packing_delta.
- O covers src/pages/SalesPage.tsx, src/components/OrderFlow.tsx and 20270101100000_order_controls.sql including private.perform_before_molds, private.order_transition, order_workspace and order_shortages.
- P covers src/components/{CustomerFunds,SaleActions,ReceiptDownload}.tsx and 20270101110000_customer_funds.sql including private.customer_fund, private.apply_order_credit and private.guard_customer_funds.
- A covers src/pages/AccountingPage.tsx, src/components/SupplierSettlements.tsx and 20270101120000_supplier_settlements.sql including supplier_payables, private.perform_operation_v2 and the existing post_journal engine.
- Numbered checks refer to supabase/tests/*.sql. API refers to server/test/routes.test.js. UI refers to src/test/{orderFlow,workspaceAccess}.test.tsx and browser smoke checks. Read the result column together with these file keys.

## Original production requirements

|ID|Client requirement|ERP before|V2 before|Status|Mismatch|Root cause|Impact|Correction or retained rule|Files and functions|Acceptance criterion|Candidate result|
|---|---|---|---|---|---|---|---|---|---|---|---|
|1|Buy mixed bulk by RM type|Multi-rate bill|Multi-line bill|F|None observed|Typed purchase lines|H|Keep separate unsorted balances|F, purchase.post|500 kg and 200 kg remain distinct|031 pass|
|2|Sort before use, reconcile pure, recovery and garbage|Residual loss, strict API|Permits all pure|C|SQL permitted repeated categories and equal input/output|Different validation layers|H|Align strict pure limit, unique categories, allocate residual cost to pure|R F, factory.post sort|500 − 400 − 90 leaves 10 kg garbage, total value 5000|031 pass for mass and value, all-pure exception unapproved|
|3|Sell categorized recovery only|Valued waste bins|Waste lots|P|No individual purchase lineage|Pooled valuation|H|Keep garbage out of stores and issue by category|F A, factory_stores|Sell 45 kg and reverse to 90|031 pass, pooled lineage remains|
|4|Shred pure stock by RM|Pure or assigned damage|Same|F|None observed|Source restricted|H|Preserve material key|R F, factory_bin|Consume pure once, prohibit raw bulk|031 and API pass|
|5|Crush shredded stock by RM|Stage bins retain RM|Inherited lot RM|F|No type mismatch observed|RM key inherited|H|Retain stage bins without creating RM masters|R F, factory_bin|Chips retain input material|031 pass|
|6a|Manual or machine washing and drying|Machine compulsory|Manual supported|P|Manual work unavailable|Machine snapshot mandatory, Dryer name ambiguous|H|Separate methods and equipment, require approved rate|R F, factory_rate_methods|Crushed to washed to dried with correct method|031 pass, rate approvals open|
|6b|Dry then hopper, or crush directly to pellets|Also allowed dried to pellet|Only approved sources|C|Dried bypassed hopper|Older route list|H|Allow crushed or hopper-dried pellet input|R F, factory.post|Direct pellet succeeds, dried to pellet fails|031 and API pass|
|7|Hopper output to final or pellets|Also accepted crushed and dried to final|Hopper path|C|Unapproved final inputs|Old run whitelist|H|Restrict final to hopper-dried or loose pellets|R F, factory.post run|Both hopper outputs allowed, both shortcuts blocked|031 and API pass|
|8a|Use available unsold pellets in final|Pellet input absent|Loose only|M|No reuse|Run source list|H|Consume loose balance under lock|R F, factory.post run|Exclude packed and sold weight|031 and API pass for source paths|
|8b|Pack and sell pellets|Sold loose|Pack, unpack and sell|I|Packing bypass|Single bin|H|Move quantity and value between bins, sell packed only|R F I, factory.post|Reject loose sale and oversell, retry once|031 pass|
|9|Final output awaits QC, pellets bypass|Separate stores and runs|Same|F|None observed|Distinct outputs|H|Preserve pending state|F, factory_qc|55 pending, zero available before QC|031 pass|
|10|Partial inspection, passed units to inventory|Incremental QC|Pass/fail split|F|None observed|Run balance checked|H|Keep loose inventory default|F I, factory_qc|30 approved and 5 rejected leave 20 pending of 55|031 pass including excess check|
|11a|Authorized direct packing|Separate step|QC destination|M|Missing linked exception|No QC route|H|Confirm, authorize and record reason in same transaction|R F I, packing_delta|Missing reason rolls back, one packed leaves zero loose|031 pass|
|11b|Authorized direct sale|Loose dispatch from orders|QC destination|P|No linked QC invoice|Separate posting paths|B|Create traceable credit invoice on approved quantity only|R F O, factory.post|Invoice once with no residual loose units|031 pass, role UAT pending|
|12|Failed units to Crusher by default or Shredder|UI default only|Damage destination|P|RPC required explicit route|Default in client|H|Default in SQL, enforce assigned recycler, retain value|R F, factory_stores|Damaged stock excluded from approved totals|031 and API pass|
|13|Classify by category, type and product|Catalogue picker|Dependent filters|P|Limited inventory context|Product-only summary|N|Expose classification with stock|I F, inventory_watch|Trace each row to catalogue hierarchy|Build passed, catalogue UAT open|
|14|Pack approved loose or direct QC|Packing ledger|Both routes|P|Only ordinary packing|Missing QC integration|H|Use same packing ledger for both|F I, packing_delta|Only packed quantity moves once|029 and 031 pass|

## Later confirmed production route

|ID|Client requirement|ERP before|V2 before|Status|Mismatch|Root cause|Impact|Correction|Files and functions|Acceptance criterion|Candidate result|
|---|---|---|---|---|---|---|---|---|---|---|---|
|15|Crushed directly to Hopper Dryer|Dried only|Crushed or dried|M|Direct input blocked|UI and SQL lists|H|Accept both, keep washed path through drying|R F, factory.post|Crushed feeds hopper without wash or dry transactions|031 and API pass|

## Additional system requirements

|ID|System requirement|ERP before|V2 before|Status|Mismatch|Root cause|Impact|Correction|Files and functions|Acceptance criterion|Candidate result|
|---|---|---|---|---|---|---|---|---|---|---|---|
|16|Dedicated shortage forecast|Stock coverage and reservations|Excludes holds|P|Held demand indistinct|No hold state|H|Exclude holds, separate packing need and production gap|I O, order_shortages|50 requested less 30 released leaves 20 open|029 and 031 pass|
|17|Packed, loose, reserved and available|Packing ledger|Separate states|I|Loose dispatch could free packed holds|Release used total quantity|H|Release consumed or excess holds only|I O, order.fulfil|One reservation per stock claim, no negative availability|029 pass and concurrent check|
|18|Multi-product orders|Multiple lines|Multiple lines|F|None observed|Line identity preserved|H|Retain line-level delivery|O, order.deliver|Two lines, 12 units, one invoice|031 pass|
|19|Partial releases, one invoice each|Transactional delivery|Multiple releases|P|Unsafe cancellation after partial delivery|Weak transition checks|B|Protect fulfilled orders and replay keys|R O, order_transition|30 then 20 yield two invoices, replay creates none|029 and 031 pass|
|20a|Advances before delivery|Invoice receipts only|Order credit|Q|No approved liability policy|Account mapping absent|B|Gate liability and allocation by company|P A, apply_order_credit|Apply cleared credit once without sales income on receipt|031 pass with fixture policy, approval open|
|20b|Release and later installments with receipts|Partial receipts|Schedules and receipts|P|No order schedule|Invoice-only collection|H|Record schedule separately, collect cash or transfer and export receipt|O P, order.installment, sale_payment.post|Payment reduces invoice without a new sale|031 pass, PDF sign-off open|
|20c|Pending, cleared, bounced and cancelled cheques|Immediate settlement|Pending flow incomplete|C|Premature settlement|Payment method treated as cleared|B|Gate clearance, reversible journal and allocations|P A, customer.fund|Pending leaves debt, bounce restores it, cancelled has no journal|031 pass with fixture policy, approval open|
|21|Six tabs, cards, dedicated profile, independent payment|Table and workspace|Cards and profile|P|No hold or full timeline|Limited status and events|N|Filter before paging, record holds and show invoice balances separately|R O, order_workspace|Completed delivery may still owe money|031, API, UI pass, full UAT open|
|22a|Operational machines, maintenance and breakdown|Status and schedules|Operational choices|P|Eligibility varied|SQL allowed idle machines|H|Align machine types and eligibility, retain bookings|F, snapshot_machine|Unavailable equipment cannot post|031 and machine suite pass, site UAT open|
|22b|Eligible employees and effective rates, payroll unchanged|Worker splits and snapshots|Sample rates|Q|Manual rate basis unspecified|No method approval|B|Bind existing rate to company and method, fail closed|F, factory_rate_methods, conversion_workers|Missing approval blocked, eight earnings total 1625 in fixture|031 and payroll suites pass, approvals open|
|23|Integrated accounting and views|Journals, statements and ledger|Sample balances and costs|P|Incomplete payable tracking and new collection paths|Source links absent|B|Use existing journals and actual balances, track new supplier credit|A P F, supplier.settle, post_journal|Settlement reversal restores payable, journals balance|031 pass, reconciliation and accountant approval open|
|24|Wide forms, live summaries, suggestions and validation|Mixed controls|Interactive demo|P|Mock data, incomplete selector parity|Prototype browser state|N|Reuse scoped data, validate server-side, update visual flow and forms|R F I O P A, Dialog.tsx|Responsive forms and eligible selections, stale writes refused|012, API and UI pass for covered cases, remaining selector and visual UAT open|
