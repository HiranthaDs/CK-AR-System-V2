---
name: reusable-field-suggestions
description: Make recurring ERP form labels reusable after a successful save, using searchable suggestions and an option to enter a new value. Apply when improving repeated free-text fields, custom dropdowns, or adding missing saved options in CK-AR.
---

# Reusable field suggestions

Reduce repetitive data entry while preserving the ability to enter a new label. A value entered once should be available to authorized users on later forms, including after a refresh or after the original record is edited.

## Select the correct kind of field

- Remember reusable labels such as job roles, departments, machine names, material types, product categories and conversion work types.
- Use the existing entity master and ID-based selector for employees, customers, suppliers, agencies, products and other actual business entities. Avoid using an isolated text suggestion as an entity identifier.
- Keep business-rule values such as payment methods, employment status and scheduled shifts constrained to the supported choices. Do not learn identifiers, account numbers, credentials, personal data, amounts, quantities, free-form notes or correction reasons as suggestions.
- Scope dependent options to their parent. For example, bank branch suggestions are filtered by the selected bank.

## Implement in this project

1. Inspect the form, validation schema, save operation and existing master tables. Reuse the source of truth when its lifecycle meets the requirement.
2. For persistent reusable labels, extend the existing saved field suggestions pattern. The migration `supabase/migrations/20261223162911_saved_field_suggestions.sql` defines the storage, capture triggers, backfill, permissions and scoped query view. Use the same scope as the source data. Employee and production-machine labels belong to the selected company, while shared product and piecework master labels can be shared.
3. Capture labels only after successful source-record saves, preferably in the same database transaction. Normalize whitespace and casing for duplicate comparison while retaining readable spelling. Backfill valid historical labels and preserve previously saved labels when a record changes.
4. For plain inputs, reuse `src/components/SavedSuggestionInput.tsx`. For established preset/manual dropdowns, use `useSavedFieldOptions` from `src/lib/fieldSuggestions.ts` to merge presets with authorized saved options. The `/field-suggestions` route supplies the company-scoped options. Keep manual entry possible when loading fails.
5. Include company, field and normalized parent context in query keys. Invalidate the `field-suggestions` query after related successful mutations. Suggestions must come from persisted data and should not depend on browser-local storage.
6. Preserve existing form validation, record identity, and historical rates. Extend the existing Supabase RLS, explicit grants, and company purge behavior for new categories when necessary.

## Verify

Test a new custom value, save and reopen another form, select the remembered value, check case/spacing deduplication and confirm that cancelled or failed saves do not create suggestions. Verify the selected company and parent-field scope and the original form's save behavior. Check desktop and mobile entry when altering the control.
