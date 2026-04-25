const express = require('express');
const { execSync } = require('child_process');
const Anthropic = require('@anthropic-ai/sdk');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3737;
const JOURNAL = path.resolve(__dirname, '..', 'brewbooks.hledger');
const PROJECT_ROOT = path.resolve(__dirname, '..');

app.use(express.json());

// Load Anthropic API key from hermes auth
function getAnthropicKey() {
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(process.env.HOME, '.hermes', 'auth.json'), 'utf8'));
    const creds = auth.credential_pool?.anthropic || [];
    return creds[0]?.access_token || '';
  } catch (e) {
    return '';
  }
}

function hledger(args) {
  try {
    return execSync(`hledger -f "${JOURNAL}" ${args}`, { encoding: 'utf8', timeout: 10000 });
  } catch (e) {
    return e.stdout || '';
  }
}

function parseBalances(output) {
  const lines = output.trim().split('\n').filter(l => l && !l.startsWith('---'));
  const results = [];
  for (const line of lines) {
    const match = line.match(/^\s*\$?([\-\d,\.]+)\s+(.+)$/);
    if (match) {
      results.push({
        amount: parseFloat(match[1].replace(/,/g, '')),
        account: match[2].trim()
      });
    }
  }
  return results;
}

function getSystemPrompt() {
  const bal = hledger('bal --depth 3 --no-total');
  const reg = hledger('reg');
  const accounts = hledger('accounts');
  
  return `You are BrewBooks Assistant — the AI bookkeeper for BrewBooks Coffee & Bookshop, a cafe at 2284 Mission Street, San Francisco.

You help the cafe owner understand their finances, answer questions about expenses and income, provide analysis, and offer advice.

## Current Financial Data (from hledger journal)

### Account Balances (depth 3)
${bal}

### Full Transaction Register
${reg}

### Chart of Accounts
${accounts}

## Business Context
- This is a cafe — food costs, labor, and rent are the big three
- Accrual basis accounting, USD
- COGS includes: food (ingredients), beverage (coffee beans, oat milk), packaging (cups, lids)
- Coffee supplier: La Colombe (wholesale)
- Oat milk: Oatly (Barista Edition)
- Food suppliers: US Foods (broadline), Restaurant Depot (cash & carry)
- Delivery platforms: DoorDash & Uber Eats (those invoices are fee statements, not revenue)
- Payroll: Gusto ($152/mo for 6 employees — that's just the platform fee)
- Utilities: PG&E (electric + gas), Verizon (internet + phone)
- Cleaning/warewash: Ecolab

Answer concisely. Use dollar amounts and percentages. Format in markdown.`;
}

// API endpoints
app.get('/api/summary', (req, res) => {
  const expenses = parseBalances(hledger('bal expenses --depth 2 --no-total'));
  const expensesDetailed = parseBalances(hledger('bal expenses --depth 3 --no-total'));
  const ap = parseBalances(hledger('bal liabilities:accounts-payable --no-total'));
  const totalExpenses = expenses.reduce((s, e) => s + e.amount, 0);
  const totalAP = ap.length ? Math.abs(ap[0].amount) : 0;

  const categories = {};
  for (const e of expensesDetailed) {
    const parts = e.account.split(':');
    const cat = parts.slice(0, 2).join(':');
    categories[cat] = (categories[cat] || 0) + e.amount;
  }

  res.json({ totalExpenses, totalAP, expenses: expensesDetailed, categories, invoiceCount: 16 });
});

app.get('/api/transactions', (req, res) => {
  const journal = fs.readFileSync(path.resolve(__dirname, '..', '2026.hledger'), 'utf8');
  const txns = [];
  const blocks = journal.split('\n\n');
  
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (!lines[0]) continue;
    const headerMatch = lines[0].match(/^(\d{4}-\d{2}-\d{2})\s+\*\s+"([^"]+)"\s*\|\s*"([^"]+)"/);
    if (!headerMatch) continue;
    
    const [, date, vendor, invoice] = headerMatch;
    let total = 0;
    const postings = [];
    
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.startsWith(';')) continue;
      const postMatch = line.match(/^(\S[\S:]+)\s+\$?([\-\d,\.]+)/);
      if (postMatch) {
        const amount = parseFloat(postMatch[2].replace(/,/g, ''));
        postings.push({ account: postMatch[1], amount });
        if (!postMatch[1].startsWith('liabilities')) total += amount;
      }
    }
    
    txns.push({ date, vendor, invoice, total: Math.round(total * 100) / 100, postings });
  }
  
  res.json(txns.sort((a, b) => a.date.localeCompare(b.date)));
});

app.get('/api/balances', (req, res) => {
  const depth = req.query.depth || 3;
  const raw = hledger(`bal expenses --depth ${depth} --no-total`);
  res.json(parseBalances(raw));
});

// Chat endpoint — streams Anthropic response via SSE using official SDK
app.post('/api/chat', async (req, res) => {
  const { message, history } = req.body;
  if (!message) return res.status(400).json({ error: 'No message' });

  const apiKey = getAnthropicKey();
  if (!apiKey) return res.status(500).json({ error: 'No API key configured' });

  const client = new Anthropic({ apiKey });
  const systemPrompt = getSystemPrompt();
  
  // Build messages array
  const msgs = [];
  if (history && history.length > 0) {
    for (const msg of history.slice(-10)) {
      msgs.push({ role: msg.role, content: msg.content });
    }
  }
  msgs.push({ role: 'user', content: message });

  // Set up SSE
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  try {
    const stream = await client.messages.stream({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 2048,
      system: systemPrompt,
      messages: msgs,
    });

    let fullContent = '';

    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        const text = event.delta.text;
        fullContent += text;
        res.write(`data: ${JSON.stringify({ type: 'chunk', content: text })}\n\n`);
      }
    }

    res.write(`data: ${JSON.stringify({ type: 'done', content: fullContent })}\n\n`);
    res.end();
  } catch (err) {
    console.error('[chat error]', err.message);
    res.write(`data: ${JSON.stringify({ type: 'error', content: err.message })}\n\n`);
    res.end();
  }
});

// Check for invoices endpoint — runs the full email→hledger pipeline
app.post('/api/check-invoices', async (req, res) => {
  const { execSync, spawn } = require('child_process');

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  function send(type, data) {
    res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
  }

  try {
    // Step 1: Run the inbox check script
    send('status', { message: 'Checking inbox…' });
    const checkOutput = execSync(
      path.join(PROJECT_ROOT, 'scripts', 'check_inbox.sh'),
      { encoding: 'utf8', timeout: 15000, cwd: PROJECT_ROOT }
    );
    const newMessages = JSON.parse(checkOutput);

    if (newMessages.length === 0) {
      send('result', { newMessages: 0, processed: 0 });
      res.end();
      return;
    }

    send('status', { message: `Found ${newMessages.length} new email(s)…` });

    // Load vendor map
    let vendorMap = {};
    let defaultAccount = 'expenses:miscellaneous';
    let payableAccount = 'liabilities:accounts-payable';
    try {
      const vmRaw = fs.readFileSync(path.join(PROJECT_ROOT, 'config', 'vendor_map.yaml'), 'utf8');
      // Simple YAML parse for vendor map (key: value format)
      const lines = vmRaw.split('\n');
      for (const line of lines) {
        const m = line.match(/^\s+"([^"]+)":\s+"([^"]+)"/);
        if (m) vendorMap[m[1].toLowerCase()] = m[2];
        const dm = line.match(/^default_account:\s+"([^"]+)"/);
        if (dm) defaultAccount = dm[1];
        const pm = line.match(/^payable_account:\s+"([^"]+)"/);
        if (pm) payableAccount = pm[1];
      }
    } catch(e) { console.error('Failed to load vendor map:', e.message); }

    const apiKey = (() => {
      try {
        const auth = JSON.parse(fs.readFileSync(path.join(process.env.HOME, '.hermes', 'auth.json'), 'utf8'));
        return auth.credential_pool?.anthropic?.[0]?.access_token || '';
      } catch(e) { return ''; }
    })();

    const agentMailKey = fs.readFileSync(
      path.join(process.env.HOME, '.config', 'agentmail', 'api_key'), 'utf8'
    ).trim();
    const inbox = 'hermes-ishan@agentmail.to';

    let processed = 0;
    const processedFile = path.join(PROJECT_ROOT, 'data', 'processed_messages.json');
    let processedIds = JSON.parse(fs.readFileSync(processedFile, 'utf8'));

    for (let i = 0; i < newMessages.length; i++) {
      const msg = newMessages[i];
      const vendor = (() => {
        const subj = msg.subject || '';
        // Format: "Invoice XXX from Vendor — BrewBooks"
        if (subj.includes('from ')) return subj.split('from ').pop().split(' —')[0].trim();
        // Format: "Invoice XXX — Vendor (Month Year)"
        const dashMatch = subj.match(/—\s*(.+?)(?:\s*\(|$)/);
        if (dashMatch) return dashMatch[1].trim();
        return 'Unknown';
      })();
      const invoiceNum = (() => {
        const subj = msg.subject || '';
        if (subj.includes('Invoice ')) {
          const after = subj.split('Invoice ').pop();
          return after.split(/\s+(?:from|—)/)[0].trim();
        }
        return 'Unknown';
      })();

      send('status', { message: `Processing ${vendor} (${i+1}/${newMessages.length})…` });

      // Get full message with attachments
      const msgEncoded = encodeURIComponent(msg.message_id);
      const fullMsgRaw = execSync(
        `curl -s "https://api.agentmail.to/v0/inboxes/${inbox}/messages/${msgEncoded}" -H "Authorization: Bearer ${agentMailKey}"`,
        { encoding: 'utf8', timeout: 15000 }
      );
      const fullMsg = JSON.parse(fullMsgRaw);

      // Check if it's an invoice
      const body = (fullMsg.text || fullMsg.preview || '').toLowerCase();
      const subject = (fullMsg.subject || '').toLowerCase();
      const isInvoice = ['invoice', 'bill', 'statement', 'payment due', 'amount due'].some(
        kw => subject.includes(kw) || body.includes(kw)
      );

      if (!isInvoice) {
        processedIds.push(msg.message_id);
        continue;
      }

      // Download PDF if available
      let pdfText = '';
      let pdfPath = null;
      const attachments = fullMsg.attachments || [];

      for (const att of attachments) {
        if (att.content_type !== 'application/pdf') continue;
        
        // Get download URL
        const attRaw = execSync(
          `curl -s "https://api.agentmail.to/v0/inboxes/${inbox}/messages/${msgEncoded}/attachments/${att.attachment_id}" -H "Authorization: Bearer ${agentMailKey}"`,
          { encoding: 'utf8', timeout: 15000 }
        );
        const attData = JSON.parse(attRaw);
        const dlUrl = attData.download_url;

        if (dlUrl) {
          const date = msg.date.slice(0, 10);
          const month = date.slice(0, 7);
          const safeVendor = vendor.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-');
          const safeInv = invoiceNum.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-');
          const dir = path.join(PROJECT_ROOT, 'invoices', month);
          fs.mkdirSync(dir, { recursive: true });
          pdfPath = path.join(dir, `${safeVendor}_${safeInv}.pdf`);

          execSync(`curl -sL "${dlUrl}" -o "${pdfPath}"`, { timeout: 15000 });

          // Extract text with pymupdf
          try {
            pdfText = execSync(
              `python3 -c "import pymupdf; doc=pymupdf.open('${pdfPath}'); print('\\n'.join(p.get_text() for p in doc))"`,
              { encoding: 'utf8', timeout: 10000 }
            );
          } catch(e) { pdfText = ''; }
        }
      }

      if (!pdfText && !isInvoice) {
        processedIds.push(msg.message_id);
        continue;
      }

      // Use Claude to parse the invoice and generate hledger entry
      send('status', { message: `Parsing ${vendor} invoice…` });

      const vendorMapStr = Object.entries(vendorMap).map(([k,v]) => `${k}: ${v}`).join('\n');
      const parsePrompt = `Parse this invoice and return ONLY a valid hledger journal entry. No explanation, no markdown code fences, just the raw journal entry.

Vendor map (match case-insensitively):
${vendorMapStr}
Default account: ${defaultAccount}
Payable account: ${payableAccount}

Rules:
- Use the INVOICE DATE (not today) in YYYY-MM-DD format
- Format: YYYY-MM-DD * "Vendor" | "Invoice #NUM"
- 4-space indent for postings
- $ prefix on all amounts
- Negative amount on payable line
- If tax is separate, add a tax line
- If freight/surcharge, add separate line
- Amounts must balance to zero
- Add a comment line (starting with ;) describing what was purchased

Invoice text:
${pdfText || body}`;

      try {
        const Anthropic = require('@anthropic-ai/sdk');
        const client = new Anthropic({ apiKey });
        const completion = await client.messages.create({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 512,
          messages: [{ role: 'user', content: parsePrompt }],
        });

        let entry = completion.content[0]?.text?.trim() || '';
        // Strip markdown fences if present
        entry = entry.replace(/^```[a-z]*\n?/gm, '').replace(/\n?```$/gm, '').trim();

        if (entry && entry.match(/^\d{4}-\d{2}-\d{2}/)) {
          // Dedup check — skip if this transaction header already exists in journal
          const journalPath = path.join(PROJECT_ROOT, '2026.hledger');
          const existingJournal = fs.readFileSync(journalPath, 'utf8');
          const entryHeader = entry.split('\n')[0].trim();
          if (existingJournal.includes(entryHeader)) {
            console.log(`Skipping duplicate: ${entryHeader}`);
          } else {
            // Append to journal
            fs.appendFileSync(journalPath, '\n' + entry + '\n');

            // Validate
            try {
              execSync(`hledger -f "${JOURNAL}" bal > /dev/null 2>&1`, { timeout: 5000 });
              processed++;
            } catch(e) {
              // Validation failed — remove the bad entry
              const journal = fs.readFileSync(journalPath, 'utf8');
              const fixed = journal.slice(0, journal.lastIndexOf('\n' + entry));
              fs.writeFileSync(journalPath, fixed);
              console.error(`Validation failed for ${vendor}, entry rolled back`);
            }
          }
        }
      } catch(e) {
        console.error(`Failed to parse invoice from ${vendor}:`, e.message);
      }

      processedIds.push(msg.message_id);
    }

    // Save processed IDs
    fs.writeFileSync(processedFile, JSON.stringify(processedIds, null, 2));

    send('result', { newMessages: newMessages.length, processed });
    res.end();

  } catch (err) {
    console.error('[check-invoices error]', err.message);
    send('error', { message: err.message });
    res.end();
  }
});

// Serve static frontend
app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`☕ BrewBooks Dashboard running at http://localhost:${PORT}`);
});
