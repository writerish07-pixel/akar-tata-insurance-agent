# Service reminders

Dealership tools for Tata Motors PCBU service follow-up.

## Service desk (frontend + backend)

The working app is the Node service desk: sign-in, an admin dashboard, a separate CRM dashboard, and the customer Booking page.

```bash
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Staff screens require login.

### First admin

Set these on the server, then start or restart:

- `ADMIN_USER_ID`
- `ADMIN_PASSWORD`

The server creates that admin if no admin exists yet. After that, the admin signs in and creates more admins or CRM staff from **Users**, including a Role choice. Extra admins land on the admin dashboard. Staff sign in to the CRM dashboard. See [`.env.example`](.env.example). Do not commit secrets.

Sign in with user id and password.

Optional: set `JWT_SECRET`. If it is blank, the server stores a generated secret in SQLite. The server issues that session token after a successful password login. It is not a sign-in field.

After admin sign-in, paste the Tata Insights JWT in **Settings → Connections**. The server stores that token and does not show it back. Customer fetch uses the saved token when it is set, then `TATA_INSIGHTS_TOKEN` if the saved token is blank.

Admin then sets **From date** and **To date** and clicks **Sync customers**. The server opens the Insights portal at `https://insights.inservices.pv.tatamotors/analytics/saw.dll?PortalGo`, follows **PCBU Service > Service Marketing > Next Service Type Report**, fills **Next Service Date Between** with that period, and loads the customers whose service is due in the selected dates. If the portal cannot be reached from the server, the sync shows a clear failure and CSV or Excel upload still works. This app does not store a Tata password.

When Railway cannot open Insights, use the office PC connector. The admin creates an upload key in **Settings → Office PC**, then the office PC uploads the Next Service Type Report. See [`connector/README.md`](connector/README.md). Tata login stays on that PC.

On first start for the admin, the server loads the sample Insights CSV into a local SQLite database at `data/service-desk.sqlite`.

- **Admin dashboard:** stats and analytics only
- **Settings:** Workshop, Connections, Uploads, Mobile number, and Office PC tabs
- **Users:** admin creates admin or CRM staff accounts, shows each account role, changes another account's role, resets passwords, and disables or deletes accounts. The last active admin cannot be disabled, demoted, or deleted.
- **CRM dashboard:** due-customer reminders, campaigns, booking confirmation, arrival, inbox counts, Excel upload, sample download, the workshop customer list, and a form to add one customer by hand
- **WhatsApp inbox:** customer replies, Confirm booking, and arrival
- **Customer:** `/book/<token>` slot booking from the WhatsApp Booking button

CRM staff can open the CRM dashboard and WhatsApp inbox. From the CRM dashboard they can send reminders, run campaigns, upload Excel, download the sample, and add one customer by hand. They cannot open admin Settings, Users, or connections. Admin can also open the CRM screens for customer work. Access details: [`CRM-ACCESS.md`](CRM-ACCESS.md).

Due-service reminders use these Meta template names: `service_due_7_day` at 7 days, `service_due_3_days` at 3 days, `service_due_1_day` at 1 day, and `service_due_today` on the due date. Template variables are `{{1}}` customer name, `{{2}}` vehicle, `{{3}}` due date, and `{{4}}` booking link. If the customer books from that link, later due-service reminders for that service stop.

When a customer books a slot, the CRM inbox records that booking and the app schedules a final reminder 2 hours before the selected time. The customer confirmation WhatsApp is not sent at booking time. The 2-hour reminder uses the proposed template `service_booking_2_hour` until Meta approves it. Saved team WhatsApp numbers on **Settings → Mobile number** get a staff booking WhatsApp with a contact link the app creates. A failed staff send is listed on the admin dashboard and on Settings → Mobile number, and the app retries that team number. After staff mark **Contacted** on that link, they can tap **Send confirmation WhatsApp**. That sends the customer template `booking_confirmed_jaipur` once, with the booking details. **Not contacted** cannot send. Staff still open the CRM dashboard or thread and click **Confirm booking** to mark the slot **Confirmed**. Confirm booking sends `booking_confirmed_jaipur` only if this booking has not already received it. If Botspace or WhatsApp is not live, customer messages are recorded in the inbox in local mode. Staff WhatsApps are recorded in the staff alert log in local mode.

On the booked date at 08:00 India time, those team numbers get a WhatsApp that the customer must arrive today, with the arrival link. Four hours after the booked time, they get a show-up WhatsApp unless arrival is already marked.

Staff mark arrival on the booked customer: **Waiting**, **Arrived**, or **Not arrived**. The staff arrival link writes the same arrival values. The CRM dashboard shows booked, confirmed, contact, and arrival status. **Not arrived** keeps the old slot visible as a no-show and starts customer service follow-up again.

WhatsApp runs in **local mode** until Botspace credentials are set on the server. Local mode records messages in the database so the CRM still works.

Set `BOTSPACE_API_KEY` and `BOTSPACE_CHANNEL_ID` to send through Botspace. Reminder, confirmation, and 2-hour sends use the exact Meta template name for that step. CRM replies include the booking link in the message text. Point the Botspace callback URL at `/webhooks/whatsapp`. **Customer message → Sync templates** reads the approved list from Botspace `GET /v1/{channelId}/template/q` with the same API key.

If Botspace is not configured, Meta Cloud API can still be used with `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`.

Tata Insights credentials stay on the server. An admin can save the Insights JWT in settings. `TATA_INSIGHTS_TOKEN` remains a fallback if no JWT is saved. When a JWT is saved, **Sync customers** uses the chosen Next Service Date range on the confirmed report. This app does not log in to the Tata portal with a password. Without a successful live fetch, import a CSV or Excel file, or load the sample file.

The earlier visual mockup remains in [`mockup/`](mockup/).

## CSV calling list

The original static due-list is still at the repository root:

```bash
python3 -m http.server 8080
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). That page does not log in to Tata Insights.

## What to export

When live fetch is blocked, export this Insights report on a dealership PC:

- Path: PCBU Service > Service Marketing > Next Service Type Report
- Filter: Next Service Date Between, then OK

Install the office connector from [`connector/README.md`](connector/README.md). Sign in to Insights yourself, download the CSV or Excel file, and let the connector upload it with the admin upload key. Assisted download is optional. If it cannot finish, download the file yourself and upload it in the connector.

Older Service Marketing reports can still be uploaded:

- Warranty End Date
- VAS and Service Leak
- Customer Retention
- Extended Warranty

Useful columns: chassis, customer, mobile, model, warranty end, last service, extended warranty, next service, registration.

CSV and `.xlsx` uploads use the same columns. Sample CSV: [`sample/insights-service-export.csv`](sample/insights-service-export.csv) (fictional customers). On **Settings → Uploads**, **Download sample Excel** saves `insights-sample.xlsx` with those importer columns and a few fake example rows. Upload that file through **Upload CSV or Excel**. **Load sample data** is still available. CRM staff can download the same sample and upload Excel from the CRM dashboard.
