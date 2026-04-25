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

// Serve static frontend
app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`☕ BrewBooks Dashboard running at http://localhost:${PORT}`);
});
