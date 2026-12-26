# Service reminders

Dealership tools for Tata Motors PCBU service follow-up.

## Service desk (frontend + backend)

The working app is the Node service desk: sign-in, an admin dashboard, the CRM work screens, and the customer booking page.

```bash
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Staff screens require login.

### First admin

Set these on the server, then start or restart:

- `ADMIN_USER_ID`
- `ADMIN_PASSWORD`

The server creates that admin if no admin exists yet. After that, the admin signs in and creates more admins or CRM staff from **Users**, including a Role choice. Admins land on the Dashboard. CRM staff land on Today. See [`.env.example`](.env.example). Do not commit secrets.

Sign in with user id and password.

Optional: set `JWT_SECRET`. If it is blank, the server stores a generated secret in SQLite. The server issues that session token after a successful password login. It is not a sign-in field.

After admin sign-in, paste the Tata Insights JWT in **Settings → Connections**. The server stores that token and does not show it back. Customer fetch uses the saved token when it is set, then `TATA_INSIGHTS_TOKEN` if the saved token is blank.

Admin then sets the next service dates and clicks **Save and fetch customers**. The server opens the Insights portal at `https://insights.inservices.pv.tatamotors/analytics/saw.dll?PortalGo`, follows **PCBU Service > Service Marketing > Next Service Type Report**, fills **Next Service Date Between** with that period, and loads the customers whose service is due in the selected dates. If the portal cannot be reached from the server, the sync shows a clear failure and CSV or Excel upload still works. This app does not store a Tata password.

When Railway cannot open Insights, use the office PC connector. The admin creates an upload key in **Settings → Office PC**, then the office PC uploads the Next Service Type Report. See [`connector/README.md`](connector/README.md). Tata login stays on that PC.

Data is kept in a SQLite database, by default `data/service-desk.sqlite`. On Railway that relative path sits on the container disk, which is replaced on every deploy. Attach a volume to the service. When `RAILWAY_VOLUME_MOUNT_PATH` is set, the desk stores the database on that volume, including when `DATABASE_PATH` is still the relative default, so staff numbers, user accounts, customers, and other saved desk data survive an update. **Settings → Uploads** shows whether the data is on the permanent disk, and the admin dashboard warns while it is not. On a new local install the server loads the sample customers so there is something to try. It never does this on a hosted or live server (Railway, `NODE_ENV=production`, or WhatsApp connected), and sample customers never get a live message.

### Screens

- **Dashboard** (admin): what needs fixing, today's figures, reminders to bookings to visits, daily charts, CRE performance and lead turnaround, calls by person, messages by type, latest sends to customers and to the team
- **Today**: one list of the customers who need someone now, most urgent first: waiting for a reply, bookings to confirm, arriving today, overdue calls, failed messages
- **Bookings**: the week by day and time, with free places, confirm, arrival, move and cancel
- **Chats**: customer replies, who is handling each one, ready answers, booking link
- **Customers**: search, filter by service status, Excel or CSV upload, sample download, add, edit and delete
- **Scorecard** (admin): one month of figures for every CRE, service advisor and mechanic, beside the month before, ready to print
- **CRE stats** (admin and CRM): assigned, connected, confirmed, showed up, the other CRE outcomes, and turnaround
- **Send reminders**: one campaign to a whole group, with the number who would get it before sending
- **Messages** (admin): preview of the reminder for a customer, and which WhatsApp templates are approved
- **Users** (admin): admin and CRM staff accounts. The last active admin cannot be turned off, demoted or deleted
- **Settings** (admin): Workshop, Booking, Reminders, Connections, Uploads, Team, Office PC
- **Customer booking page**: `/book/<token>`, in Hindi or English. The customer picks an open day and any time from 9:30 am to 5:00 pm, and can change or cancel it from the same link

The desk also works on a phone. Who can open what: [`CRM-ACCESS.md`](CRM-ACCESS.md).

### Rules worth knowing

- All times are India time. Automatic reminders go out between 9 am and 8 pm (**Settings → Reminders**).
- Customers choose any time from 9:30 am to 5:00 pm. Each chosen time takes 3 cars, and Sunday is closed, until those are changed in **Settings → Booking**.
- A visit marked **Arrived** is closed the next day. The next service is then counted from that visit.
- A customer who replies STOP gets no more reminders, booking confirmations or 2-hour messages until they reply START or staff turn them back on.
- A visit nobody marks is closed two days after the booked day, and reminders start again. It stays on the call list as "Did they come?" and can still be marked.
- A reminder missed on its day (7, 3, 1 or 0 days before) goes out the next day.
- **Did not come** sends the reminder again, and says so if it could not.
- If the confirmation WhatsApp fails, **Send confirmation WhatsApp** on the booking tries again.
- Team links stop working 30 days after the booked day. A customer booking link works for at least six months after it was sent.
- A failed reminder is tried again a few times, then listed under **Messages that failed**.
- Customers who are due soon but not at 7, 3, 1 or 0 days can only be reached by a campaign if an approved template is named in **Settings → Reminders**.
- Admin Dashboard, CRM Today and Customers can select several customers and delete them after confirmation. The same cascade as deleting one customer is used.
- **Send reminder to all customers** uses only `service_due_7_day`, `service_due_3_days`, `service_due_1_day` and `service_due_today`. A customer with an open booking is skipped. The result shows how many were sent, skipped and failed.
- A mobile number is stored once, after the same 10-digit normalisation the desk already uses. A new record with a mobile that is already stored is rejected, and the existing customer is not overwritten. Upload keeps the good rows and lists the rejected mobiles.

### Protect the WhatsApp callback

Without a secret, anyone who knows the address can post a made-up customer reply. Set `WEBHOOK_SECRET` to a long random word, then give Botspace the callback address `https://<your app>/webhooks/whatsapp?token=<the same word>`. With the Meta Cloud API, set `WHATSAPP_APP_SECRET` instead.

Due-service reminders use these Meta template names: `service_due_7_day` at 7 days, `service_due_3_days` at 3 days, `service_due_1_day` at 1 day, and `service_due_today` on the due date. Template variables are `{{1}}` customer name, `{{2}}` vehicle, `{{3}}` due date, and `{{4}}` booking link. If the customer books from that link, later due-service reminders for that service stop.

Customers choose any minute from 9:30 am to 5:00 pm. **Settings → Booking** limits the cars booked in each hour (3 unless changed) and, if filled in, the cars in one day.

When a customer books a slot, **Chats** records that booking and the app schedules a final reminder 2 hours before the selected time. The customer confirmation WhatsApp is not sent at booking time. The 2-hour reminder uses the proposed template `service_booking_2_hour` until Meta approves it. Each new booking is given to one saved team WhatsApp number on **Settings → Team**. The desk picks at random among the saved numbers that currently have the fewest bookings, so every saved number is used and the same booking alert is not sent to every number. That CRE gets the staff booking WhatsApp with a contact link the app creates. The admin dashboard shows each CRE’s assigned, connected, confirmed and arrived counts, plus turnaround from the booking alert to the call mark and to confirmation. A failed staff send is listed on the admin dashboard and on Settings → Team, and the app retries that team number. On the contact link, the CRE calls the customer first, then taps **I called them**. **Confirm booking** becomes active only after that call mark. After **Confirm booking**, **Send confirmation WhatsApp** becomes active and sends the customer template `booking_confirmed_jaipur` once, with the booking details. **Could not reach** cannot confirm or send. It opens a desk callback for the assigned CRE every 15 minutes until the call connects and the booking is confirmed, stopping at the booked slot time. There is no approved staff WhatsApp for that callback, so the reminder stays on the CRE link and the CRM screens. After the booked slot, a booking nobody confirmed is cancelled and the existing customer follow-up starts again. A booking the desk confirmed, or a customer who has arrived, is kept. CRM staff can also confirm and send the confirmation WhatsApp. Today, Bookings, Chats and Customers show whether the team has called, with the time of that mark, and the callback state. Open CRM screens refresh on their own, so a CRE mark, confirm or send shows without a full reload. If the WhatsApp still needs to go out, CRM Confirm booking sends `booking_confirmed_jaipur` only if this booking has not already received it. CRM staff can open **CRE stats** for the same assigned, connected, confirmed, showed up, other CRE outcomes and turnaround figures as the admin dashboard. They still cannot open Users, Settings, or team-number editing. If Botspace or WhatsApp is not live, customer messages are recorded in the chat in local mode. Staff WhatsApps are recorded in the staff alert log in local mode.

On the booked date at 08:00 India time, the assigned CRE gets a WhatsApp that the customer must arrive today, with the arrival link. Four hours after the booked time, they get a show-up WhatsApp unless arrival is already marked.

Staff mark arrival on the booked customer: **Arrived** or **Did not come**. The staff arrival link writes the same arrival values. **Did not come** keeps the old slot visible as a no-show and starts customer service follow-up again.

WhatsApp runs in **local mode** until Botspace credentials are set on the server. Local mode records messages in the database so the CRM still works.

**Who attended the car.** Add service advisors and mechanics in **Settings → Team**. Once names are saved, **Arrived** needs one of each, in the CRM and on the CRE's arrival link. While a list is empty, arrivals are saved without that name and the dashboard asks the admin to fill it.

**Giving a customer to a CRE.** In **Chats**, the assign list has everyone with a login and every saved team number. Choosing a CRE sends them a WhatsApp. If the customer has an open booking, that booking moves to the CRE and `service_booking_confirmed` is sent. If not, `staff_lead_assigned` is sent, with a link to call the customer, save the result and book a time. The link works for 30 days and stops when the customer is given to someone else. If the WhatsApp fails, the chat says so and offers **Send again**. `staff_lead_assigned` must be approved first:

> Hello team, a customer has been given to you to call. Customer {{1}}, mobile {{2}}, vehicle {{3}}, reason {{4}}. Open this link to call the customer and save the result: {{5}}. Akar Tata, Jaipur, Rajasthan

**CRE logins.** In **Users**, add a user with the role **CRE** and choose the saved team number it belongs to. That login opens **My day**, **My customers**, **Chats**, **My bookings** and **My numbers**, and only for customers given to that CRE. They can read and answer those chats, call, save the result, book, move, cancel, confirm, mark arrivals, write a note and send the booking link. The server refuses everything else. Calls saved there count in the same figures as the WhatsApp links, which keep working without a login. Removing the team number stops the login until another CRE is chosen for it.

**Cars that came back.** When a car arrives within 30 days of its last visit, the dashboard lists it and counts it for the advisor and mechanic of the earlier visit, in the period it came back. **Different problem** takes it out of the figures. Bookings and the CRE's pages show "Back after … days" beforehand. Only visits marked as arrived in this app are known.

**Ratings.** Off until switched on in **Settings → Reminders**. The day after a visit the customer gets `service_feedback` with a link to a 1 to 5 rating page in English and Hindi. It is sent once per visit, inside the reminder hours, never after STOP, and never for a visit more than 3 days old. A rating of 3 or less puts the chat on the waiting list and shows on the dashboard with the advisor and mechanic until someone marks it solved. The app refuses to switch this on through Botspace until the template is approved:

> Hello {{1}}, thank you for bringing your {{2}} for service. How was it? Please give a rating from 1 to 5 here: {{3}}. It takes less than a minute. Akar Tata, Jaipur, Rajasthan

Set `BOTSPACE_API_KEY` and `BOTSPACE_CHANNEL_ID` to send through Botspace. Reminder, confirmation, and 2-hour sends use the exact Meta template name for that step. CRM replies include the booking link in the message text. Point the Botspace callback URL at `/webhooks/whatsapp`. **Messages → Check with Botspace** reads the approved list from Botspace `GET /v1/{channelId}/template/q` with the same API key.

If Botspace is not configured, Meta Cloud API can still be used with `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`.

Tata Insights credentials stay on the server. An admin can save the Insights JWT in settings. `TATA_INSIGHTS_TOKEN` remains a fallback if no JWT is saved. When a JWT is saved, **Save and fetch customers** uses the chosen Next Service Date range on the confirmed report. This app does not log in to the Tata portal with a password. Without a successful live fetch, import a CSV or Excel file, or load the sample file.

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

CSV and `.xlsx` uploads use the same columns. Sample CSV: [`sample/insights-service-export.csv`](sample/insights-service-export.csv) (fictional customers). On **Settings → Uploads**, **Download sample Excel** saves `insights-sample.xlsx` with those importer columns and a few fake example rows. Upload it with **Choose file**. CRM staff can do both from **Customers**.
