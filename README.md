# Service reminders

Dealership tools for Tata Motors PCBU service follow-up.

## Service desk (frontend + backend)

The working app is the Node service desk: admin dashboard, CRM WhatsApp inbox, and customer Booking page.

```bash
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000).

On first start the server loads the sample Insights CSV into a local SQLite database at `data/service-desk.sqlite`.

- **Admin:** due customers, reminder campaigns, CSV/sample import, connection settings
- **CRM:** outbound reminders, inbound replies, staff replies
- **Customer:** `/book/<token>` slot booking from the WhatsApp Booking button

WhatsApp runs in **local mode** until Botspace credentials are set on the server. Local mode records messages in the database so the CRM still works.

Set `BOTSPACE_API_KEY` and `BOTSPACE_CHANNEL_ID` to send through Botspace. Also set `BOTSPACE_TEMPLATE_ID` to an approved reminder template whose first variable is the booking URL. CRM replies include the booking link in the message text. Point the Botspace callback URL at `/webhooks/whatsapp`.

If Botspace is not configured, Meta Cloud API can still be used with `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`.

Tata Insights credentials, if used, stay in server environment variables. Live portal fetch stays off unless `TATA_INSIGHTS_LIVE=1`. Without a successful live fetch, import a CSV or load the sample file. See [`.env.example`](.env.example). Do not commit secrets.

The earlier visual mockup remains in [`mockup/`](mockup/).

## CSV calling list

The original static due-list is still at the repository root:

```bash
python3 -m http.server 8080
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). That page does not log in to Tata Insights.

## What to export

Insights report names this project is built around:

- Warranty End Date
- VAS and Service Leak
- Customer Retention
- Extended Warranty

Useful columns: chassis, customer, mobile, model, warranty end, last service, extended warranty, next service, registration.

Sample file: [`sample/insights-service-export.csv`](sample/insights-service-export.csv) (fictional customers).
