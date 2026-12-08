# Confirmed review rounds

The Reviews progress API returns only the current round. Data Connector supplies current_round_num and started_at in reviews_reviews.csv; reviews_workflow_notes.csv supplies explicit round_num values. Extract timestamps are UTC according to the bundled Autodesk schema.

The first submission uses the explicit started_at field, never created_at. Later submission timestamps come from completed INITIATOR progress events. An exact timestamp join to a uniquely numbered export note identifies the round. An unmatched note, document-copy date, reviewer handover, or date difference never becomes a submission. A new submission newer than the extract stays unnumbered until confirmed.

The server reads the two CSV files from the newest successful SB05 extraction, checks every five minutes, and retains the last good history on failure. Existing read-only OAuth access is sufficient. Schedule Reviews-only extractions under the same Autodesk account in Insight > Data Connector. Round history can lag live review status; the register displays its extraction time. Live reviews retain their existing refresh mechanism and Friday-excluded Saudi calendar.

Known submission timestamps are retained by explicit round number. A returned, unsubmitted initiator step does not reset package age. The UI distinguishes History unavailable, Not submitted, and Not applicable. All times display in UTC+3. Details show rounds beyond the first three as well.

## Historical backfill verified on 8 December 2026

Three intermediate submissions preceded this integration and were no longer accessible through current-round progress. Their Initiator panels in Forma were inspected directly; the unique matching numbered note records provide exact timestamps. These specific records are allowlisted in round-history.mjs, not generalized into a note-date heuristic.

| Review | Round | Note ID | UTC timestamp | Forma UI displayed in UAE time |
|---|---|---|---|---|
| 66 | 2 | 218235491 | 2026-11-15 08:23:22.120Z | Nov 15, 12:23 PM |
| 176 | 2 | 219275132 | 2026-12-01 13:29:34.173Z | Dec 1, 5:29 PM |
| 176 | 3 | 219379481 | 2026-12-02 14:41:27.550Z | Dec 2, 6:41 PM |

Source extraction job: 98759316-6aab-476c-8cbf-6e81e6bcb454. Source CSV and schema audit are saved outside the repository in outputs/SB05_Round_History_2026-12-08. Credentials, signed download links, note text and complete extracts are never committed.

## References

- https://aps.autodesk.com/en/docs/acc/v1/reference/http/reviews-getreviewprogress-GET
- https://aps.autodesk.com/en/docs/bim360/v1/reference/http/data-connector-jobs-GET/
- https://aps.autodesk.com/en/docs/bim360/v1/reference/http/data-connector-jobs-jobId-data-listing-GET/
- https://help.autodesk.com/cloudhelp/ENU/Docs-Insight/files/Data_Connector.html

## On-demand Refresh

Refresh requests one Reviews-only, one-time extraction with sendEmail=false after the owner reconnects Autodesk with data:read data:create. Existing read-only tokens continue reading reviews/history but cannot create extractions. All viewers share an atomic reservation and 65-minute cooldown (at most 23 manual requests in 24 hours, reserving capacity for the daily extraction; other applications may still consume the account quota). Repeated polling within one Refresh never requests another job. Background polling imports the completed extraction and open pages update automatically. Autodesk extraction is asynchronous; Refresh does not promise immediate completion. Failed or uncertain creation attempts retain the cooldown to prevent duplicate jobs.
