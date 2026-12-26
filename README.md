# Mailman

A local web email client for Gmail, Outlook and Proton Mail, with local archiving.

It runs only on your machine (`127.0.0.1`) and talks to your mail provider over IMAP/SMTP.

## Features

- Multiple accounts: Gmail, Outlook, Proton Mail
- Browse folders and read the latest 50 messages (HTML is sanitized, remote images blocked)
- Search a folder by subject, sender or body
- Compose, send and reply
- Download attachments
- **Archive:** saves a local `.eml` copy of a message, and can also move it to the server's Archive folder

## Requirements

- Node.js 18 or newer
- An app password (Gmail, Outlook) or Proton Mail Bridge (Proton)

## Install and run

```bash
npm install
npm start
```

Open http://127.0.0.1:5173. To use another port, set `PORT` first (PowerShell: `$env:PORT=5000; npm start`).

Some Windows machines reserve port ranges. If you see `EACCES`, pick a different port.

## Add your accounts

In the sidebar, open **Add account**, choose the provider, enter your email and the password described below, then click **Add**. The app tests the login before saving.

### Gmail

1. Turn on 2-Step Verification at https://myaccount.google.com/security.
2. Create an app password at https://myaccount.google.com/apppasswords.
3. Use that 16-character password in Mailman, not your normal password.

IMAP is enabled by default for Gmail accounts.

### Outlook / Microsoft 365

1. Turn on two-step verification in your Microsoft account security settings.
2. Create an app password under **Security > Advanced security options > App passwords**.
3. Use that password in Mailman.

Limits: Many Outlook.com and Microsoft 365 accounts have password sign-in over IMAP disabled and require OAuth. Mailman does not support OAuth yet, so those accounts will fail to sign in.

### Proton Mail

Proton has no public IMAP server, so you need Proton Mail Bridge. Bridge requires a paid Proton plan.

1. Install and sign in to Proton Mail Bridge from https://proton.me/mail/bridge.
2. Keep Bridge running.
3. In Bridge, open your account's mailbox configuration and copy the **Bridge password**. It is not your Proton password.
4. In Mailman, choose Proton, enter your Proton address and the Bridge password.

Mailman connects to Bridge at `127.0.0.1` on ports 1143 (IMAP) and 1025 (SMTP), the Bridge defaults. If your Bridge uses other ports, edit `PRESETS.proton` in `server.js`.

## Archiving

Open a message and click **Archive (save local copy)**.

- The message is saved as `archive/<account>/<folder>/<date>_<subject>_<uid>.eml`. Attachments are inside the `.eml`.
- Tick **also move to server Archive folder** to also move it on the server. Mailman uses the folder marked as Archive, Gmail's All Mail, or a folder named `Archive`. If none exists, the local copy is still saved and you get an error.
- Click **Local archive** in the sidebar to browse saved messages.

Open `.eml` files with any mail client, or with Mailman's local archive.

## Where data is stored

| Path | Contents |
| --- | --- |
| `data/accounts.json` | Your accounts, **including passwords in plain text** |
| `archive/` | Archived `.eml` files |

Both are in `.gitignore`. Do not commit or share them. Protect them with disk encryption and normal file permissions.

## Security notes

- The server listens only on `127.0.0.1`. Do not expose it to a network, because it has no login.
- Use app passwords, not your main account passwords, so you can revoke them.

## Limitations

- No OAuth sign-in yet
- Shows the latest 50 messages per folder, with no paging
- No drafts, and no attachments when composing
- Mailman does not sync archived mail back to the server
