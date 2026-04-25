const express = require('express');
const { execSync } = require('child_process');
const path = require('path');

const app = express();
const PORT = 3737;
const JOURNAL = path.resolve(__dirname, '..', 'brewbooks.hledger');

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

function parseRegister(output) {
  const entries = [];
  const lines = output.trim().split('\n');
  let current = null;

  for (const line of lines) {
    // Lines starting with a date are new transactions
    const dateMatch = line.match(/^(\d{4}-\d{2}-\d{2})\s+"([^"]*)".*?\$\s*([\-\d,\.]+)/);
    if (dateMatch) {
      if (current) entries.push(current);
      current = {
        date: dateMatch[1],
        description: dateMatch[2],
        amount: parseFloat(dateMatch[3].replace(/,/g, ''))
      };
    }
  }
  if (current) entries.push(current);
  return entries;
}

// API endpoints
app.get('/api/summary', (req, res) => {
  const expenses = parseBalances(hledger('bal expenses --depth 2 --no-total'));
  const expensesDetailed = parseBalances(hledger('bal expenses --depth 3 --no-total'));
  const ap = parseBalances(hledger('bal liabilities:accounts-payable --no-total'));
  const totalExpenses = expenses.reduce((s, e) => s + e.amount, 0);
  const totalAP = ap.length ? Math.abs(ap[0].amount) : 0;

  // Category rollups for the pie chart — roll up to depth-2
  const categories = {};
  for (const e of expensesDetailed) {
    const parts = e.account.split(':');
    const cat = parts.slice(0, 2).join(':');
    categories[cat] = (categories[cat] || 0) + e.amount;
  }

  // Also get depth-3 for more granular view
  const categoriesDepth3 = {};
  for (const e of expensesDetailed) {
    categoriesDepth3[e.account] = (categoriesDepth3[e.account] || 0) + e.amount;
  }

  res.json({ totalExpenses, totalAP, expenses: expensesDetailed, categories, invoiceCount: 16 });
});

app.get('/api/transactions', (req, res) => {
  const raw = hledger('reg expenses --output-format csv 2>/dev/null || echo ""');
  // Fallback: parse the journal directly
  const fs = require('fs');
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

app.get('/api/monthly', (req, res) => {
  const raw = hledger('bal expenses --monthly --no-total');
  res.json({ raw });
});

// Serve static frontend
app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`☕ BrewBooks Dashboard running at http://localhost:${PORT}`);
});
