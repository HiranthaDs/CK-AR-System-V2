# Staged production and customer orders

## Before switching a company

1. Take a database backup. Apply `20261230221122_factory_stores.sql` and then `20261230221123_order_delivery.sql` alongside the matching API and client. Keep the existing company selected during reconciliation.
2. Reconcile physical raw material, work in progress and finished stock. The switch treats the remaining bulk balance as **unsorted**. Resolve any previously sorted bulk first. Check legacy chip weights and identify each raw material and processing stage. Legacy chip classification supports Crushed and Dried. Resolve stock in other stages before switching.
3. In Inventory → Packing, verify existing finished goods counts per owner. Enter the quantity already packed from the unclassified balance. The remainder becomes unpacked. Check existing reservations and unbilled deliveries in Sales → Order shortages. Do not invoice previously fulfilled units again.
4. Under Production → Master, check RM types, waste categories, bulk purchase rates and machine registrations. Create conversion types with the exact names **Shredder**, **Crusher**, **Washing**, **Dryer**, **Hopper Dryer** and **Pellet** for the processes in use. Set the approved effective rate per kg for each. Review the labour basis with payroll before posting.
5. As an administrator, open Production → Master → RM types and enable staged production for this company. This switch persists. The old conversion and production entry forms are replaced, and manual stock adjustments are restricted. Staged runs and conversions are locked against ordinary reversal. Investigate posting errors before issuing downstream stock. There is no automatic rollback of a factory chain.
6. Add any missing washing, dryer or hopper dryer machines and verify active status. In Stores, classify legacy chip balances using their verified material and weight. Repeat the checks separately for CK and AR.

## Posting and reconciliation

- Record actual bulk weight on purchase. During sorting, enter pure weight and each recoverable category's weight and **approved total inventory value**. The remaining cost goes to pure material. Loss equals input minus pure and recovered waste.
- Allocate each process's input kg across participating workers once. Conversion piecework goes to open earnings. Sorting, run, QC and packing staff are activity records. These entries do not create extra wages.
- Crushed, dried and hopper-dried stock can feed a production run or pellet process. Pellets bypass QC. Sell pellets or waste from Sales.
- Check runs in batches. Pass units become unpacked finished goods. For damage, weigh the pieces in kg and select Crusher or Shredder. The QC pending count must agree with the uninspected pieces on site.
- In Inventory → Packing, record taken and packed units, crew and method. Only the packed units move. Verify any pre-existing unclassified stock before dispatch.

## Delivering an order

1. In Sales → Orders → New order, add all products and agreed unit prices. Confirming the order leaves stock unchanged. Use Order shortages to reserve packed stock if needed.
2. Open the order number and choose **Release stock & create invoice**. Select only the products being delivered. Enter total units and the subset going out unpacked. Confirm unpacked dispatch explicitly.
3. For 50 requested and 30 available, release 30. The invoice covers 30 and the remaining order quantity is 20. Reopen the same order when stock arrives to invoice the remaining 20.
4. Record each receipt against its invoice using cash, bank transfer, cheque or other. Completion refers to delivery. The invoice balance remains open until fully paid. Enter the payment reference in notes. Cheque clearance is not tracked separately.
5. For an erroneous invoice, review and reverse linked receipts before reversing the invoice. Check restored stock, remaining order quantities and reservations before reissuing. Reversed deliveries remain visible in the profile.

## Owner dashboard

Apply `20261230223701_owner_operations.sql` after both factory and delivery migrations. Deploy the matching API and frontend. Open Overview → Owner dashboard. The view requires system administration access or all five read permissions for dashboard, reports, inventory, production and sales for the selected company. The CK and AR switches open the corresponding company portal. The dashboard reads one company's data at a time.

Check the snapshot time before the shift briefing. Open **Work plan** and review overdue orders, products requiring counts and units awaiting QC first. Expand a product to see individual orders, reservations and targets. Select **All products** to include stock without current demand.

- Demand includes remaining units on confirmed, in-progress and ready orders. Pending requests are separate. Review lines with unverified opening stock or uncertain previous deliveries before deciding quantities.
- For a product with 50 units due, 20 packed, 10 unpacked and 8 pending QC, pack 10 if shipping packed. The current shortage is 20 units. If all 8 pass, production still needs 12. If 2 fail, the need becomes 14. Recheck the shortage after inspection. Stock minimums are a separate planning consideration.
- Use Materials to identify bottlenecks and check each RM type. Output & QC and Machines use the chosen activity dates. Today's stock, reservations, pending QC and machine states stay current. Production counts include posted runs. QC counts follow inspection dates. Finance & staff follows the fiscal year in the portal.
- Print the current panel to share the plan. Recommendations do not assign work, release stock or change payroll.

Sample screenshots show the [desktop work plan](owner-preview/work-plan.png), [mobile view](owner-preview/mobile.png), [material flow](owner-preview/materials.png) and [sorting preview](owner-preview/sorting.png).

## Order profiles

Apply `20261230224911_order_profiles.sql` after the owner dashboard migration and deploy the matching API and frontend. CK and AR each have their own order sequence. Existing numbers stay unchanged. New numbers use at least four digits and continue from 9999 to 10000. Use the company and order number together when looking up an order.

In **Sales → New invoice**, [choose an order](order-preview/invoice-order.png) by customer name or order number. The picker includes confirmed, in-progress and ready orders for the current company, including previous years. Check the customer, PO and order number. Review the [delivery quantities](order-preview/invoice-delivery.png) and remove any lines that will ship later. **Release & invoice** creates one unpaid invoice and releases only the selected units. Use Receipts to collect full or partial payment. **Direct sale** creates an invoice without an order and leaves order balances unchanged.

You can also open Sales → Orders and select the order. Under **Deliver & invoice**, check available quantities and select **Sell available stock**. Reduce quantities for a smaller delivery and check any unpacked units before releasing. Each delivery generates its own invoice linked to the same order. Use **Invoices & payments** to review receipts and record further payments.

Sample order with 50 units requested and 30 available on [desktop](order-preview/profile.png) and [mobile](order-preview/mobile.png).

## Molds and production planning

Apply `20261231044232_production_molds.sql` after the order profile migration. The migration enables the PostgreSQL `btree_gist` extension for overlapping booking checks. Deploy the API and frontend together. Register the molds physically held by each company before scheduling injection molding.

- Open **Production → Master → Molds** or use **Save & add mold** on an active product. Enter the number of physical copies that share the same location, acquisition date and status. Each receives a permanent code. The preview shows the next expected codes. Use the saved codes for labels if someone else adds molds at the same time.
- Codes use the size and type initials. Products with matching prefixes share a sequence within that company. Product name changes update the displayed mold name while existing codes stay unchanged.
- Open **Production plan → New plan**. Select a machine and period in Sri Lanka time. For injection molding, pick the product first to filter the molds or select a mold to fill in its product. The machine and mold can each have only one booking at a time. A new slot may start when the previous one ends.
- If a tool or machine becomes unavailable, check **Needs review**. Edit the affected booking or cancel it to release the slot. Saving a plan reserves time only. Post actual output, stock and work through the existing production workflow.

See the [mold list](mold-preview/molds.png), [add form](mold-preview/add.png) and production plan on [desktop](mold-preview/plan.png) and [mobile](mold-preview/plan-mobile.png).
