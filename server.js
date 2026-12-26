const express = require('express');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const nodemailer = require('nodemailer');
const sanitizeHtml = require('sanitize-html');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA = path.join(__dirname, 'data');
const ACCOUNTS_FILE = path.join(DATA, 'accounts.json');
const ARCHIVE_DIR = path.join(__dirname, 'archive');
fs.mkdirSync(DATA, { recursive: true });

// Gmail/Outlook: use an app password (or OAuth, not implemented). Proton: run Proton Mail Bridge.
const PRESETS = {
  gmail: { imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true } },
  outlook: { imap: { host: 'outlook.office365.com', port: 993, secure: true }, smtp: { host: 'smtp.office365.com', port: 587, secure: false } },
  proton: {
    imap: { host: '127.0.0.1', port: 1143, secure: false, tls: { rejectUnauthorized: false } },
    smtp: { host: '127.0.0.1', port: 1025, secure: false, tls: { rejectUnauthorized: false } },
  },
};

const load = () => (fs.existsSync(ACCOUNTS_FILE) ? JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')) : []);
const save = (a) => fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(a, null, 2));
const getAccount = (id) => {
  const a = load().find((x) => x.id === id);
  if (!a) throw Object.assign(new Error('Unknown account'), { status: 404 });
  return a;
};

async function withImap(acc, fn) {
  const p = PRESETS[acc.provider];
  const client = new ImapFlow({
    ...p.imap,
    auth: { user: acc.email, pass: acc.password },
    logger: false,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => {});
  }
}

const safe = (s) => String(s || '').replace(/[^\w.@-]+/g, '_').slice(0, 60);

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const h = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => res.status(e.status || 500).json({ error: e.message }));

app.get('/api/accounts', h((req, res) =>
  res.json(load().map(({ password, ...a }) => a))));

app.post('/api/accounts', h(async (req, res) => {
  const { provider, email, password } = req.body;
  if (!PRESETS[provider] || !email || !password) return res.status(400).json({ error: 'provider, email, password required' });
  const acc = { id: crypto.randomUUID(), provider, email, password };
  await withImap(acc, async () => {}); // verify credentials
  save([...load(), acc]);
  res.json({ id: acc.id, provider, email });
}));

app.delete('/api/accounts/:id', h((req, res) => {
  save(load().filter((a) => a.id !== req.params.id));
  res.json({ ok: true });
}));

app.get('/api/accounts/:id/folders', h(async (req, res) => {
  const acc = getAccount(req.params.id);
  const list = await withImap(acc, (c) => c.list());
  res.json(list.map((f) => ({ path: f.path, name: f.name, specialUse: f.specialUse || null })));
}));

app.get('/api/accounts/:id/messages', h(async (req, res) => {
  const acc = getAccount(req.params.id);
  const folder = req.query.folder || 'INBOX';
  const out = await withImap(acc, async (c) => {
    const lock = await c.getMailboxLock(folder);
    try {
      const total = c.mailbox.exists;
      if (!total) return [];
      const msgs = [];
      const q = String(req.query.q || '').trim();
      let range = `${Math.max(1, total - 49)}:*`;
      let opts = {};
      if (q) {
        const uids = await c.search({ or: [{ subject: q }, { from: q }, { body: q }] }, { uid: true });
        if (!uids.length) return [];
        range = uids.slice(-50).join(',');
        opts = { uid: true };
      }
      for await (const m of c.fetch(range, { uid: true, envelope: true, flags: true }, opts)) {
        msgs.push({
          uid: m.uid,
          subject: m.envelope.subject || '(no subject)',
          from: (m.envelope.from || []).map((a) => a.name || a.address).join(', '),
          date: m.envelope.date,
          seen: m.flags.has('\\Seen'),
        });
      }
      return msgs.sort((a, b) => b.uid - a.uid);
    } finally {
      lock.release();
    }
  });
  res.json(out);
}));

app.get('/api/accounts/:id/message', h(async (req, res) => {
  const acc = getAccount(req.params.id);
  const { folder, uid } = req.query;
  const source = await withImap(acc, async (c) => {
    const lock = await c.getMailboxLock(folder);
    try {
      const m = await c.fetchOne(String(uid), { source: true }, { uid: true });
      return m.source;
    } finally {
      lock.release();
    }
  });
  const p = await simpleParser(source);
  const html = p.html
    ? sanitizeHtml(p.html, {
        allowedTags: sanitizeHtml.defaults.allowedTags.filter((t) => t !== 'img'),
        allowedSchemes: ['http', 'https', 'mailto'],
      })
    : null;
  res.json({
    subject: p.subject, from: p.from?.text, to: p.to?.text, date: p.date,
    messageId: p.messageId, html, text: p.text,
    attachments: p.attachments.map((a) => ({ filename: a.filename, size: a.size })),
  });
}));

function sendAttachment(res, parsed, index) {
  const a = parsed.attachments[Number(index)];
  if (!a) return res.status(404).json({ error: 'No such attachment' });
  const name = safe(a.filename) || 'attachment';
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type('application/octet-stream').send(a.content);
}

app.get('/api/accounts/:id/attachment', h(async (req, res) => {
  const acc = getAccount(req.params.id);
  const source = await withImap(acc, async (c) => {
    const lock = await c.getMailboxLock(String(req.query.folder));
    try {
      return (await c.fetchOne(String(req.query.uid), { source: true }, { uid: true })).source;
    } finally {
      lock.release();
    }
  });
  sendAttachment(res, await simpleParser(source), req.query.index);
}));

app.get('/api/archive/attachment', h(async (req, res) => {
  const file = path.resolve(ARCHIVE_DIR, String(req.query.file || ''));
  if (!file.startsWith(ARCHIVE_DIR + path.sep) || !fs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
  sendAttachment(res, await simpleParser(fs.readFileSync(file)), req.query.index);
}));

// Archive = save a local .eml copy; optionally also move the message to the server's Archive folder.
app.post('/api/accounts/:id/archive', h(async (req, res) => {
  const acc = getAccount(req.params.id);
  const { folder, uid, moveOnServer } = req.body;
  const result = await withImap(acc, async (c) => {
    const lock = await c.getMailboxLock(folder);
    try {
      const m = await c.fetchOne(String(uid), { source: true, envelope: true }, { uid: true });
      const dir = path.join(ARCHIVE_DIR, safe(acc.email), safe(folder));
      fs.mkdirSync(dir, { recursive: true });
      const d = m.envelope.date ? new Date(m.envelope.date).toISOString().slice(0, 10) : 'undated';
      const file = path.join(dir, `${d}_${safe(m.envelope.subject) || 'no-subject'}_${uid}.eml`);
      fs.writeFileSync(file, m.source);

      let moved = null;
      if (moveOnServer) {
        const boxes = await c.list();
        const dest = boxes.find((b) => b.specialUse === '\\Archive')
          || boxes.find((b) => b.specialUse === '\\All')
          || boxes.find((b) => b.name.toLowerCase() === 'archive');
        if (!dest) throw Object.assign(new Error(`Saved locally to ${file}, but no server Archive folder found`), { status: 409 });
        await c.messageMove(String(uid), dest.path, { uid: true });
        moved = dest.path;
      }
      return { file, moved };
    } finally {
      lock.release();
    }
  });
  res.json(result);
}));

app.get('/api/archive', h((req, res) => {
  const items = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.eml')) items.push(path.relative(ARCHIVE_DIR, p));
    }
  };
  walk(ARCHIVE_DIR);
  res.json(items.sort().reverse());
}));

app.get('/api/archive/view', h(async (req, res) => {
  const file = path.resolve(ARCHIVE_DIR, String(req.query.file || ''));
  if (!file.startsWith(ARCHIVE_DIR + path.sep) || !fs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
  const p = await simpleParser(fs.readFileSync(file));
  res.json({
    subject: p.subject, from: p.from?.text, to: p.to?.text, date: p.date,
    html: p.html ? sanitizeHtml(p.html, { allowedTags: sanitizeHtml.defaults.allowedTags.filter((t) => t !== 'img'), allowedSchemes: ['http', 'https', 'mailto'] }) : null,
    text: p.text, attachments: p.attachments.map((a) => ({ filename: a.filename, size: a.size })),
  });
}));

app.post('/api/accounts/:id/send', h(async (req, res) => {
  const acc = getAccount(req.params.id);
  const { to, subject, text, inReplyTo } = req.body;
  const p = PRESETS[acc.provider].smtp;
  const t = nodemailer.createTransport({ ...p, auth: { user: acc.email, pass: acc.password } });
  await t.sendMail({ from: acc.email, to, subject, text, ...(inReplyTo ? { inReplyTo, references: inReplyTo } : {}) });
  res.json({ ok: true });
}));

const PORT = Number(process.env.PORT) || 5173;
app.listen(PORT, '127.0.0.1', (err) => {
  if (err) { console.error(err.message); process.exit(1); }
  console.log(`Mailman on http://127.0.0.1:${PORT}`);
});
