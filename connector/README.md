# Office Insights connector

Runs on the dealership PC that can already open Tata Insights. You sign in yourself. This program does not ask for a Tata password, cookie, or token.

## Windows install

1. Install [Node.js 22 or newer](https://nodejs.org).
2. Copy this repository onto the office PC, or download the ZIP from GitHub and extract it.
3. Double-click `connector\start.bat`.
4. The connector opens at [http://127.0.0.1:3847](http://127.0.0.1:3847).

If `start.bat` is blocked, open Command Prompt in the `connector` folder and run:

```bat
npm install
node server.js
```

Then open [http://127.0.0.1:3847](http://127.0.0.1:3847).

## Admin setup in the service desk

1. Sign in to the Railway app as admin.
2. Open **My dashboard**.
3. In **Settings → Office PC**, type a label and click **Create upload key**.
4. Copy the key. It is shown once.

## Use on the office PC

1. Paste the Railway URL and upload key.
2. Click **Test upload key**. The connector saves those values and shows the result under the buttons. **Save settings** still works if you want to save without testing.
3. Set **From date** and **To date**.
4. Click **Open Insights**. Sign in yourself.
5. Open **PCBU Service > Service Marketing > Next Service Type Report**.
6. Fill **Next Service Date Between**, then OK.
7. Download CSV or Excel.
8. In the connector, **Choose downloaded CSV or Excel**, then **Upload to service desk**.

**Try assisted download** uses a browser on this PC after you sign in. If Insights does not complete that path, use the manual download above. The connector does not bypass Cloudflare.

The upload key is stored only in `%USERPROFILE%\.akar-tata-connector\config.json`. Tata login stays in the office browser.
