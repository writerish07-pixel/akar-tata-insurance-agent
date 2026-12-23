# CRM access plan and admin layout

This is the access and layout plan for the Akar Tata service desk. Implementation follows this plan. Production is not changed. This work does not merge its own pull request.

PR 11 is merged on `main`. Confirm booking and arrival status already exist. This redesign keeps that CRM flow and moves it onto the CRM staff screens.

## Roles

| Role | Who | Lands on |
| --- | --- | --- |
| Admin | Dealership admin account, including extra admins created on Users | Admin dashboard |
| CRM staff | Staff user created by admin | CRM dashboard |

Each signed-in person keeps their own session. CRM staff work the workshop customer list owned by the first active admin, so the inbox and bookings are the same workshop records the admin imported. Staff do not get a separate empty customer list.

## What CRM staff can open

CRM staff can open only these screens after sign-in:

1. **CRM dashboard** (`#crm`)
   - Counts: unread replies, booked slots, confirmed bookings, waiting, arrived, not arrived
   - Due-customer list with **Remind** and reminder campaigns
   - **Upload Excel** using the same customer columns as the admin CSV or Excel upload
   - **Download sample**, the same sample Excel the admin Uploads tab already downloads
   - Workshop customer list for this dealership. A successful upload shows the imported customers here. A failed upload shows the error on the page
   - **Add one customer** by hand: name, mobile, vehicle, registration or chassis, service due date, and optional last service date
   - Booking board for customers who already chose a slot
   - **Confirm booking** on a Booked slot. Confirming marks the slot **Confirmed**. It records or sends `booking_confirmed_jaipur` only if this booking has not already received that customer confirmation
   - Arrival buttons: **Waiting**, **Arrived**, **Not arrived**
   - **Open chat** on a booked customer
2. **WhatsApp inbox** (`#inbox`)
   - Conversation list, search, inbound and outbound filters
   - Thread view and customer replies
   - **Add Booking button** on a reply
   - Booking bar on a booked thread: Confirm booking and arrival
   - **Simulate customer reply** only while WhatsApp is in local mode
3. **Sign out**

CRM staff may use these actions:

- Read workshop threads, booked customers, and the workshop customer list
- Upload Excel and download the sample Excel from the CRM dashboard
- Reply to a customer
- Confirm a booking. That marks the slot Confirmed and sends `booking_confirmed_jaipur` only if this booking has not already received it
- Mark arrival
- Open the customer booking page from a Booking button in a thread

## What CRM staff cannot open

Staff must not see admin settings or admin tools. These stay closed in the menu and return **403** if called:

- Admin dashboard analytics
- Customer reminder preview and **Send this reminder**
- **Users**, including creating accounts or changing roles
- **Settings**, including workshop details, Tata Insights JWT, date range, Sync customers, admin Uploads, sample data, office PC upload keys, and team WhatsApp numbers on the Mobile number tab
- Connection status for Insights JWT and upload keys
- Insights sync
- Load sample data from Settings

CRM staff can upload Excel and download the sample from the CRM dashboard. They still cannot open Settings. Admin Settings uploads stay available to admin.

Staff also cannot open another workshop’s data. Confirm booking, arrival, threads, and replies are limited to the workshop owner’s customers.

## What admin can open

Admin can open:

1. **Dashboard** (`#admin`)
   - Stats and analytics: Due soon, Overdue, campaigns sent, booked slots, confirmed bookings, follow-up stopped, booking confirmations, 2-hour reminders, contacted, no-shows, follow-up restarted, staff alerts, and team numbers
   - Read-only staff alert sends, including failed team WhatsApps and the send error
2. **CRM dashboard** and **WhatsApp inbox**, same customer work as CRM staff
3. **Customer message** (`#customer`)
   - Reminder preview, send this reminder, open booking page
4. **Settings** (`#settings`) with related tabs:
   - **Workshop** — dealership name, WhatsApp display name, reminder window, service interval, public booking URL
   - **Connections** — Insights status, Tata Insights JWT, Next Service Date from/to, Sync customers, WhatsApp mode
   - **Uploads** — CSV or Excel upload, download sample Excel, load sample data, and add one customer by hand
   - **Mobile number** — add, edit, and remove team WhatsApp numbers that receive staff booking alerts. Saving a number does not create a desk login.
   - **Office PC** — create, copy, list, and revoke upload keys
5. **Users** (`#users`)
   - Create an admin or CRM staff account with user id, password, and role
   - Show each account's role, change another account's role, reset password, disable, enable, or delete
   - Cannot disable, demote, or delete the last active admin
6. **Sign out**

Admin dashboard shows stats and the staff alert send list. Reminder sending, booking confirmation, arrival, and inbox work live on the CRM screens. Failed staff WhatsApps stay on the dashboard and on Settings → Mobile number.

## Admin layout

```
Sidebar
  Dashboard
  CRM dashboard
  WhatsApp inbox
  Customer message
  Settings
  Users
  Sign out

Dashboard
  Stats row
  Staff alert sends

Settings
  [Workshop] [Connections] [Uploads] [Mobile number] [Office PC]
  one tab panel at a time
```

The dashboard is analytics only. Daily reminder and booking work lives on the CRM screens. Related setup lives under Settings tabs.

## CRM layout

```
Sidebar
  CRM dashboard
  WhatsApp inbox
  Sign out

CRM dashboard
  Booking and arrival stats
  Due customers: Remind
  Reminder campaigns
  Customer list: Upload Excel, Download sample
  Booking board: Confirm booking, arrival, Open chat

WhatsApp inbox
  Threads | Thread, booking bar, replies
```

## Booking confirm and arrival

Until staff confirm, a customer slot stays **Booked**. Confirming changes it to **Confirmed**. If this booking has not already received the customer confirmation, Confirm booking records or sends `booking_confirmed_jaipur`. The old Namaste confirmation text is not sent. Arrival starts as **Waiting**. Staff can set **Arrived** or **Not arrived** from the CRM dashboard or the inbox booking bar. Team WhatsApp numbers can also open the app-created contact and arrival links without a desk login.

Booking a slot does not send the customer confirmation. The 2-hour customer reminder is still scheduled at booking time.

**Contacted** on the staff link records the call. It does not click Confirm booking. After **Contacted**, the same link shows **Send confirmation WhatsApp**. That button sends one `booking_confirmed_jaipur` message and records it in the customer thread. **Not contacted**, or a blank contact mark, cannot send. A failed send can be retried. A successful send is not sent again. Staff send does not mark the slot Confirmed.

**Not arrived** in CRM, or **Did not show up** on the staff arrival link, keeps the old booking visible as a no-show, frees the customer to book again, and starts customer service follow-up again.

## Out of scope

- Merge to `main`
- Deploy
- Production data or live WhatsApp send
- Changing Tata passwords or storing secrets in the repo
