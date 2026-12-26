# Who can open what

| Role | Who | Lands on |
| --- | --- | --- |
| Admin | Admin accounts created on the server or on **Users** | Dashboard |
| CRM staff | Staff accounts created by an admin | Today |

Everyone works on the same workshop records. Each person has their own sign-in, so calls, notes and replies carry their user id.

| Screen | Address | Admin | CRM staff |
| --- | --- | --- | --- |
| Dashboard | `#dashboard` | Yes | No |
| Today | `#today` | Yes | Yes |
| Bookings | `#bookings` | Yes | Yes |
| Chats | `#chats` | Yes | Yes |
| Customers | `#customers` | Yes | Yes |
| CRE stats | `#cre` | Yes | Yes |
| Send reminders | `#campaigns` | Yes | Yes |
| Messages | `#messages` | Yes | No |
| Users | `#users` | Yes | No |
| Settings | `#settings` | Yes | No |

Old addresses (`#admin`, `#crm`, `#inbox`, `#customer`) open the matching new screen.

## CRM staff can

- Reply to customers, take or pass on a chat, and add a booking link
- Save the result of a call, a call-back day and a team note
- Book, confirm, move and cancel a service, and mark **Arrived** (with the service advisor and mechanic) or **Did not come**
- Send the confirmation WhatsApp after the team has marked the call
- See a Could not reach callback on Today, Bookings, Chats and Customers
- See CRE stats: assigned, connected, confirmed, showed up, the other CRE outcomes, and turnaround
- Send one reminder, a campaign, or a reminder to all customers
- Upload Excel or CSV, download the sample, add, edit and delete customers

## Only admins can

- Delete several customers at once
- See the dashboard and the other reports
- See ratings, each advisor's and mechanic's figures, and mark an unhappy customer as solved
- Preview reminders and check which templates are approved
- Change workshop details, booking times, reminder hours, connections, team numbers, service advisors, mechanics and office PC keys
- Create users, change roles, reset passwords, turn off or delete accounts

The server refuses the admin-only requests with **403** for staff. It is not only hidden in the menu.

## Links without a sign-in

- **Customer booking page:** the customer's own link shows their first name, car and booking, and nothing else about them.
- **Team links:** team WhatsApp numbers get a link to mark a call, then confirm the booking, then send the customer confirmation, or mark an arrival. A customer given to a CRE in Chats gets the CRE a link to call that customer. **Could not reach** shows a callback every 15 minutes until the booked time. It works for that booking only. A team number is not a user account.

## Sign-in safety

- After 8 wrong passwords, sign-in for that user id from that address pauses for 15 minutes.
- A new password or turning an account off ends that person's open sessions. A changed role applies at once.

## CRE logins

An admin adds these in **Users** with the role **CRE** and the CRE's saved team number. A CRE sees only customers given to them:

- **My day:** who to call, in order, and who arrives today
- **My customers**, **My bookings** and **My numbers**
- **Chats:** read and reply to the WhatsApp chats of their own customers. CRM staff and admins can read and reply to every chat
- Save a call, book, move, cancel or confirm, mark arrivals, write a note, send the booking link

A CRE login cannot open the full customer list, other customers' chats, reminders, dashboard, users or settings, and cannot edit or delete a customer.
