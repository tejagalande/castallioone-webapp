# Castallio One — Job Data Correction Dry-Run Report

**Generated:** 2026-12-08T06:38:55.079Z  
**Source Snapshot:** `scripts\seo-generator\jobs.json`  
**Mode:** Dry-Run Preview (Zero production rows modified)

## Summary

| Metric | Count |
|---|---:|
| Total Records Inspected | 14 |
| Eligible Active Unique Listings | 6 |
| Eligible Total Positions (Openings) | 6 |
| Location Corrections / Flags | 5 |
| Salary Ambiguity / Verification Flags | 10 |
| Expired / Gibberish / Test Records | 8 |
| Role / Industry Scope Flags | 0 |
| Unlinked Employer Names ("Castallio Enterprise Partner") | 14 |
| Likely Duplicate Pairs | 0 |

## 1. Location Corrections & Flags

| Job ID | Title | Original | Proposed | Action | Evidence |
|---|---|---|---|---|---|
| `a724ce21` | BIM Modeler | Kochi, Maharashtra | Kochi, Kerala | `auto_correct_eligible` | Deterministic match in maintained India locations dataset v2.0.0 ("Kochi" -> Kochi, Kerala). |
| `1bf8b0f4` | Revit RCC Detailer | Amritsar, Maharashtra | Amritsar, Punjab | `auto_correct_eligible` | Deterministic match in maintained India locations dataset v2.0.0 ("Amritsar" -> Amritsar, Punjab). |
| `ab5603f4` | Revit Modeler (Architectural / Structural) | amritsar, Maharashtra | Amritsar, Punjab | `auto_correct_eligible` | Deterministic match in maintained India locations dataset v2.0.0 ("amritsar" -> Amritsar, Punjab). |
| `5ecf15fc` | PHE Design Engineer | Bangalore, Karnataka | Bengaluru, Karnataka | `auto_correct_eligible` | Deterministic match in maintained India locations dataset v2.0.0 ("Bangalore" -> Bengaluru, Karnataka). |
| `9d79641f` | BIM Engineer | Ahmedabad, Maharashtra | Ahmedabad, Gujarat | `auto_correct_eligible` | Deterministic match in maintained India locations dataset v2.0.0 ("Ahmedabad" -> Ahmedabad, Gujarat). |

## 2. Salary Verification & Ambiguity Queue (Never Inferred)

| Job ID | Title | Original Min–Max (Period) | Action | Evidence |
|---|---|---|---|---|
| `a724ce21` | BIM Modeler | 40000–60000 (null) | `queue_for_admin_review` | Original values (40000 - 60000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `5ecf15fc` | PHE Design Engineer | 8–13 (null) | `queue_for_admin_review` | Original values (8 - 13, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `640ddd18` | Plumbing MEP modeler | 30000–35000 (null) | `queue_for_admin_review` | Original values (30000 - 35000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `269ede54` | MEP Modeler  Discipline : HVAC (Ventilation) | 35000–40000 (null) | `queue_for_admin_review` | Original values (35000 - 40000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `cc20bb85` | Architect | 40000–60000 (null) | `queue_for_admin_review` | Original values (40000 - 60000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `7532bfaf` | Junior BIM Modeler | 20000–20000 (null) | `queue_for_admin_review` | Original values (20000 - 20000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `9d79641f` | BIM Engineer | 30000–35000 (null) | `queue_for_admin_review` | Original values (30000 - 35000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `4e320573` | SketchUp Modeler | 30000–35000 (null) | `queue_for_admin_review` | Original values (30000 - 35000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `845e66b5` | Structural Engineer | 20000–25000 (null) | `queue_for_admin_review` | Original values (20000 - 25000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |
| `645709ce` | Structural Engineer | 2000–55000 (null) | `queue_for_admin_review` | Original values (2000 - 55000, period=null) lack explicit deterministic unit evidence. Must omit from public display/schema until employer or admin verifies. |

## 3. Authenticity, Test Data & Expiry Flags

| Job ID | Title | Posted | Freshness Expiry | Flagged Test | Reasons | Action |
|---|---|---|---|---|---|---|
| `4e8eec2e` | BIM Engineer Intern | 2026-11-20 | 2026-12-05 | No | past_platform_freshness_window | `mark_expired_or_archive` |
| `cc20bb85` | Architect | 2026-11-19 | 2026-12-04 | No | past_platform_freshness_window | `mark_expired_or_archive` |
| `7532bfaf` | Junior BIM Modeler | 2026-11-18 | 2026-12-03 | No | past_platform_freshness_window | `mark_expired_or_archive` |
| `9d79641f` | BIM Engineer | 2026-11-17 | 2026-12-02 | No | past_platform_freshness_window | `mark_expired_or_archive` |
| `4e320573` | SketchUp Modeler | 2026-11-17 | 2026-12-02 | No | past_platform_freshness_window | `mark_expired_or_archive` |
| `5f9fa7e0` | BIM Coordinator(MEPF) | 2026-11-17 | 2026-12-02 | No | past_platform_freshness_window | `mark_expired_or_archive` |
| `845e66b5` | Structural Engineer | 2026-10-12 | 2026-12-04 | No | past_platform_freshness_window | `mark_expired_or_archive` |
| `645709ce` | Structural Engineer | 2026-09-19 | 2026-11-18 | YES | gibberish_or_test_content, past_platform_freshness_window | `queue_for_admin_removal` |

## 4. Reversible Backfill SQL Strategy

- Only `auto_correct_eligible` deterministic mappings are included in the automated UP script.
- All `queue_for_admin_review` items (including ambiguous salaries like `8–13`) are written to `job_data_correction_audit` with `status = 'pending_review'` and omitted from public metadata/JSON-LD until verified.
- Every applied update records `original_value` in `job_data_correction_audit` so a single-transaction rollback restores original values cleanly.
