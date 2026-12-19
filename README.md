# Service reminders

Dealership web app for Tata Motors PCBU service follow-up. Import a CSV shaped like common Tata Insights Service Marketing exports, then work a due-soon list for warranty ending, service due / leak, and extended warranty.

A clickable **visual mockup** of the later admin dashboard, CRM WhatsApp inbox, and customer Booking message is in [`mockup/`](mockup/). It uses sample data only. It does not log in to Tata Insights and does not send WhatsApp.

This app does **not** log in to Tata Insights. Cloud access to that portal is blocked, so staff export reports on a dealership PC and upload the CSV here.

## Run

From the repository root:

```bash
python3 -m http.server 8080
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Use **Load sample data** to try the app without a real export.

GitHub Pages can serve the same static files from the repository root.

## What to export

Insights report names this app is built around:

- Warranty End Date
- VAS and Service Leak
- Customer Retention
- Extended Warranty

The importer accepts common header spellings. Useful columns:

| Field | Example headers |
| --- | --- |
| Chassis | Chassis No, Chassis Number, VIN |
| Customer | Customer Name, Owner Name |
| Mobile | Mobile No, Contact Number |
| Model | Model, Vehicle Model |
| Warranty end | Warranty End Date, Warranty Expiry |
| Last service | Last Service Date, Last Visit Date |
| Extended warranty | Extended Warranty End Date, EW End Date |
| Next service (optional) | Next Service Due Date |
| Registration (optional) | Registration No, Vehicle No |

If a header is not recognised, map the columns in the import panel. Dates may be `YYYY-MM-DD`, `DD/MM/YYYY`, `DD-MM-YYYY`, or `DD-MMM-YYYY`.

Sample file: [`sample/insights-service-export.csv`](sample/insights-service-export.csv) (fictional customers).

## Reminder status

Each due item can be marked **pending**, **contacted**, or **done**. Status, notes, imported rows, and settings stay in the browser (`localStorage`) on that device. Re-importing the same chassis keeps the existing status.

## Due rules (defaults)

- **Warranty ending:** standard warranty end is within 90 days, or ended in the last 30 days.
- **Service due:** next service date if the export has one; otherwise last service date plus 180 days. Overdue rows from the last 365 days are treated as service leak / retention follow-up.
- **Extended warranty:** EW end date in the same window, or standard warranty ending with no EW date on the row (renewal pitch).

Change the date window and service interval on the due-soon panel. Confirm the real Insights column names against a live export before relying on the lists for calling.
