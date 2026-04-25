# ☕ BrewBooks — Agentic Plain Text Accounting

Automated bookkeeping for a cafe using [hledger](https://hledger.org), email invoice ingestion, and an AI-powered dashboard.

**How it works:** Invoices arrive via email → PDFs are downloaded and parsed → transactions are auto-categorized and appended to an hledger journal → a web dashboard shows real-time financials with an AI chat assistant.

![Dashboard](https://img.shields.io/badge/stack-hledger%20%2B%20Node.js%20%2B%20Claude-blue)

---

## Architecture

```
Email (AgentMail inbox)
    │
    ├─ Cron job checks every 15 min (or manual button click)
    │
    ├─ Downloads PDF attachments
    │
    ├─ Extracts text with pymupdf
    │
    ├─ Claude parses invoice → hledger journal entry
    │
    ├─ Appends to journal, validates with hledger
    │
    └─ Dashboard auto-refreshes
```

## Prerequisites

- **Node.js** ≥ 18 (for the dashboard server)
- **hledger** (plain text accounting tool)
- **Python 3** with `pymupdf` (`pip install pymupdf`)
- **Hermes Agent** (for the cron job — optional if only using the dashboard)
- **AgentMail** account (for email inbox — [agent.email](https://agent.email))
- **Anthropic API key** (for the AI chat assistant and invoice parsing)

## Setup

### 1. Install dependencies

```bash
# hledger
sudo apt-get install hledger    # or: brew install hledger

# Python PDF extraction
pip install pymupdf

# Node.js dashboard
cd accounting/brewbooks/dashboard
npm install
```

### 2. Configure credentials

The app reads credentials from these locations at runtime — **nothing is stored in the repo**:

| Credential | Location | How to set up |
|---|---|---|
| Anthropic API key | `~/.hermes/auth.json` | Set up via `hermes auth add` or manually add to credential pool |
| AgentMail API key | `~/.config/agentmail/api_key` | Sign up at [agent.email](https://agent.email), store key in this file |

**If you don't use Hermes Agent**, you can set the Anthropic key directly:

```bash
# Create the auth file manually
mkdir -p ~/.hermes
cat > ~/.hermes/auth.json << 'EOF'
{
  "credential_pool": {
    "anthropic": [{
      "access_token": "sk-ant-your-key-here"
    }]
  }
}
EOF
chmod 600 ~/.hermes/auth.json
```

For AgentMail:

```bash
mkdir -p ~/.config/agentmail
echo "your-agentmail-api-key" > ~/.config/agentmail/api_key
chmod 600 ~/.config/agentmail/api_key
```

### 3. Configure your inbox

Edit `accounting/brewbooks/config/settings.yaml` and set your AgentMail inbox address:

```yaml
inbox_id: "your-inbox@agentmail.to"
```

Also update the inbox address in `accounting/brewbooks/scripts/check_inbox.sh`.

## Running

### Start the dashboard

```bash
cd accounting/brewbooks/dashboard
node server.js
```

Opens at **http://localhost:3737** with two tabs:

- **📊 Dashboard** — KPIs, expense charts, transaction table
- **💬 Assistant** — AI chat powered by Claude that knows your full financial data

### Check for invoices

Either:
- Click the **📬 Check Invoices** button in the dashboard header
- Or wait for the Hermes cron job (every 15 min)

### hledger commands

```bash
cd accounting/brewbooks

# Balance sheet
hledger -f brewbooks.hledger bal

# Income statement
hledger -f brewbooks.hledger is

# Transaction register
hledger -f brewbooks.hledger reg

# Expenses by category
hledger -f brewbooks.hledger bal expenses --depth 2

# Specific vendor
hledger -f brewbooks.hledger reg desc:"La Colombe"
```

## Project Structure

```
accounting/brewbooks/
├── brewbooks.hledger          # Root journal (includes other files)
├── accounts.hledger           # Chart of accounts (60+ cafe-specific)
├── 2026.hledger               # Current year transactions
├── config/
│   ├── settings.yaml          # Inbox, paths, preferences
│   └── vendor_map.yaml        # Vendor → expense account mapping
├── dashboard/
│   ├── server.js              # Express API + invoice pipeline
│   ├── public/index.html      # Dashboard + chat UI
│   └── package.json
├── data/
│   └── processed_messages.json # Tracks handled email IDs
├── invoices/                  # Downloaded PDF invoices by month
│   └── 2026-04/
├── scripts/
│   └── check_inbox.sh         # Polls AgentMail for new messages
└── docs/
    └── plan.md                # Full implementation plan
```

## How Invoice Processing Works

1. `check_inbox.sh` polls the AgentMail API for new messages
2. Filters out already-processed message IDs
3. For each new invoice email:
   - Fetches full message with attachments
   - Downloads PDF via the AgentMail attachment API (two-step: get download URL → fetch)
   - Extracts text with `pymupdf`
   - Sends extracted text to Claude with the vendor map and hledger formatting rules
   - Claude returns a ready-to-use hledger journal entry
   - Entry is appended to `2026.hledger`
   - `hledger bal` validates the journal — bad entries are rolled back
   - Duplicate detection prevents double-entries on re-runs
4. Message ID is added to `processed_messages.json`

## Security Notes

- **No secrets in the repo** — API keys are read at runtime from `~/.hermes/` and `~/.config/`
- **Invoice PDFs are stored locally** — they contain vendor/business data but no API credentials
- **processed_messages.json** contains email message-IDs (RFC 2822 format) — not sensitive
- **settings.yaml** contains the inbox email address — public by design (it receives invoices)
- The Anthropic API key is read from Hermes's credential pool (`~/.hermes/auth.json`)

## Customization

### Add a new vendor mapping

Edit `config/vendor_map.yaml`:

```yaml
vendors:
  "New Vendor Name": "expenses:category:subcategory"
```

### Add new expense accounts

Edit `accounts.hledger`:

```
account expenses:new:category
```

### Change the AI model

In `dashboard/server.js`, search for `claude-sonnet-4-20250514` and replace with your preferred model.

## Tech Stack

- **hledger** — plain text double-entry accounting
- **AgentMail** — email inbox for AI agents
- **Anthropic Claude** — invoice parsing + chat assistant
- **pymupdf** — PDF text extraction
- **Express.js** — dashboard API server
- **Chart.js** — data visualization
- **marked.js** — markdown rendering in chat

## License

MIT
