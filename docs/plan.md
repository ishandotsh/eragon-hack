# BrewBooks — Agentic Plain Text Accounting for a Cafe

> **For Hermes:** Use this plan to implement the BrewBooks cafe accounting system task-by-task.

**Goal:** An automated plain text accounting system using hledger, where a Hermes cron job monitors an AgentMail inbox every 15 minutes, downloads invoice PDFs, parses them, and appends transactions to the journal.

**Architecture:** Hermes cron job → shell script pre-check (polls AgentMail API for new messages) → Hermes agent processes invoices (downloads PDF, uses built-in vision/OCR to parse, categorizes, appends to hledger) → validates with `hledger check`.

**Tech Stack:** hledger 1.19.1, AgentMail REST API, Hermes cron + vision tools, bash/curl

**Working directory:** `/home/ishan/work/hack`
**Project root:** `./accounting/brewbooks/` (git-tracked)

---

## Directory Structure

```
accounting/brewbooks/
├── brewbooks.hledger          # Main journal (includes sub-files)
├── accounts.hledger           # Account declarations
├── 2026.hledger               # Current year transactions
├── config/
│   ├── vendor_map.yaml        # Vendor → account mapping
│   └── settings.yaml          # Inbox ID, paths, preferences
├── data/
│   └── processed_messages.json # Track which email message IDs we've handled
├── invoices/                  # Downloaded PDFs organized by month
│   └── .gitkeep
├── scripts/
│   └── check_inbox.sh         # Cron pre-check: polls inbox, outputs new invoice emails
├── docs/
│   └── plan.md                # This file
└── .gitignore
```

### .gitignore
```
# Sensitive config (API keys referenced by path, not stored here)
# Keep invoices in git for audit trail — or add invoices/ here if too large
```

---

## Chart of Accounts

Designed for a cafe business, accrual basis, USD.

### Assets
```
assets:bank:checking              ; Main business checking
assets:bank:savings               ; Business savings
assets:cash:register              ; Cash register / petty cash
assets:cash:tips                  ; Tip pool (if managed)
assets:accounts-receivable        ; Catering invoices outstanding
assets:inventory:food             ; Food inventory
assets:inventory:beverage         ; Coffee beans, milk, syrups, etc.
assets:inventory:supplies         ; Cups, lids, napkins
assets:prepaid:rent               ; Prepaid rent
assets:prepaid:insurance          ; Prepaid insurance
```

### Liabilities
```
liabilities:accounts-payable              ; Unpaid vendor invoices
liabilities:credit-card:business          ; Business credit card
liabilities:sales-tax-payable             ; Collected sales tax owed
liabilities:payroll:wages-payable         ; Accrued wages
liabilities:payroll:taxes-payable         ; Payroll taxes owed
liabilities:loan:equipment                ; Equipment financing
liabilities:loan:business                 ; Business loan / line of credit
```

### Equity
```
equity:owner-investment           ; Capital contributions
equity:owner-draws                ; Owner withdrawals
equity:retained-earnings          ; Prior year earnings
equity:opening-balances           ; Opening balance equity
```

### Revenue
```
revenue:sales:food                ; Food/pastry sales
revenue:sales:beverage            ; Coffee, tea, drinks
revenue:sales:merchandise         ; Branded mugs, bags, etc.
revenue:sales:catering            ; Catering orders
revenue:other:tips                ; Tips (if pass-through)
revenue:other:interest            ; Bank interest
```

### Expenses — Cost of Goods Sold
```
expenses:cogs:food                ; Ingredients, pastries (wholesale)
expenses:cogs:beverage            ; Coffee beans, milk, syrups, tea
expenses:cogs:packaging           ; Cups, lids, sleeves, bags, straws
```

### Expenses — Operating
```
expenses:payroll:wages            ; Employee wages
expenses:payroll:taxes            ; Employer payroll taxes (FICA, FUTA, etc.)
expenses:payroll:benefits         ; Health insurance, PTO, etc.

expenses:rent                     ; Monthly lease
expenses:utilities:electric       ; Electricity
expenses:utilities:gas            ; Natural gas
expenses:utilities:water          ; Water/sewer
expenses:utilities:internet       ; Internet/phone
expenses:utilities:trash          ; Waste removal

expenses:equipment:purchase       ; Espresso machine, grinder, fridges
expenses:equipment:maintenance    ; Repairs, servicing
expenses:equipment:smallwares     ; Utensils, pitchers, tampers
expenses:equipment:lease          ; Equipment lease payments

expenses:supplies:cleaning        ; Cleaning products, sanitizer
expenses:supplies:office          ; Receipt paper, pens, printer ink
expenses:supplies:pos             ; POS system fees, card readers

expenses:marketing:advertising    ; Social media ads, local ads
expenses:marketing:promotions     ; Loyalty programs, discounts
expenses:marketing:design         ; Menu design, signage

expenses:insurance:general        ; General liability
expenses:insurance:property       ; Property insurance
expenses:insurance:workers-comp   ; Workers' compensation

expenses:professional:accounting  ; Bookkeeper, CPA
expenses:professional:legal       ; Attorney
expenses:professional:consulting  ; Business consulting

expenses:licenses:business        ; Business license
expenses:licenses:food-permit     ; Health dept / food handling
expenses:licenses:liquor          ; Liquor license (if applicable)

expenses:delivery:platforms       ; DoorDash, UberEats commissions
expenses:delivery:supplies        ; Delivery-specific packaging

expenses:bank:fees                ; Bank fees, merchant processing
expenses:bank:interest            ; Loan interest
expenses:depreciation             ; Equipment depreciation
expenses:miscellaneous            ; Catch-all (should be rare)
```

---

## Vendor Mapping

Maps known vendor names (from invoices/email senders) to hledger accounts.
Stored in `config/vendor_map.yaml`.

```yaml
vendors:
  # --- Food & Beverage Suppliers ---
  "Sysco": "expenses:cogs:food"
  "US Foods": "expenses:cogs:food"
  "Restaurant Depot": "expenses:cogs:food"
  "Performance Food": "expenses:cogs:food"
  "Counter Culture Coffee": "expenses:cogs:beverage"
  "Intelligentsia": "expenses:cogs:beverage"
  "Stumptown": "expenses:cogs:beverage"
  "La Colombe": "expenses:cogs:beverage"
  "Oatly": "expenses:cogs:beverage"
  "Clover Sonoma": "expenses:cogs:beverage"

  # --- Packaging ---
  "WebstaurantStore": "expenses:cogs:packaging"
  "Eco-Products": "expenses:cogs:packaging"
  "World Centric": "expenses:cogs:packaging"

  # --- Utilities ---
  "PG&E": "expenses:utilities:electric"
  "Pacific Gas": "expenses:utilities:electric"
  "ConEdison": "expenses:utilities:electric"
  "Duke Energy": "expenses:utilities:electric"
  "Comcast": "expenses:utilities:internet"
  "AT&T": "expenses:utilities:internet"
  "Verizon": "expenses:utilities:internet"
  "Spectrum": "expenses:utilities:internet"
  "Republic Services": "expenses:utilities:trash"
  "Waste Management": "expenses:utilities:trash"

  # --- Equipment ---
  "La Marzocco": "expenses:equipment:purchase"
  "Bunn": "expenses:equipment:purchase"
  "Vitamix": "expenses:equipment:purchase"
  "True Refrigeration": "expenses:equipment:purchase"

  # --- Payroll ---
  "Gusto": "expenses:payroll:wages"
  "ADP": "expenses:payroll:wages"
  "Paychex": "expenses:payroll:wages"

  # --- Software / POS ---
  "Square": "expenses:supplies:pos"
  "Toast": "expenses:supplies:pos"
  "Clover": "expenses:supplies:pos"
  "Lightspeed": "expenses:supplies:pos"

  # --- Insurance ---
  "State Farm": "expenses:insurance:general"
  "Hartford": "expenses:insurance:general"
  "Next Insurance": "expenses:insurance:general"

  # --- Delivery Platforms ---
  "DoorDash": "expenses:delivery:platforms"
  "UberEats": "expenses:delivery:platforms"
  "Uber Eats": "expenses:delivery:platforms"
  "Grubhub": "expenses:delivery:platforms"

  # --- Marketing ---
  "Meta": "expenses:marketing:advertising"
  "Facebook": "expenses:marketing:advertising"
  "Google Ads": "expenses:marketing:advertising"
  "Yelp": "expenses:marketing:advertising"
  "Canva": "expenses:marketing:design"

  # --- Professional ---
  "QuickBooks": "expenses:professional:accounting"
  "Intuit": "expenses:professional:accounting"

  # --- Cleaning ---
  "Ecolab": "expenses:supplies:cleaning"
  "Cintas": "expenses:supplies:cleaning"

default_account: "expenses:miscellaneous"
payable_account: "liabilities:accounts-payable"
```

---

## Implementation Tasks

### Task 1: Initialize Git Repo & Directory Structure

**Objective:** Set up the git repo and create all directories and placeholder files.

```bash
cd /home/ishan/work/hack/accounting/brewbooks
git init
mkdir -p invoices config data scripts docs
touch invoices/.gitkeep
echo '[]' > data/processed_messages.json
```

Create `.gitignore`:
```
# Don't track API keys or secrets
.env
*.key

# OS files
.DS_Store
```

### Task 2: Create Account Declarations

**Objective:** Write `accounts.hledger` with all account declarations using `account` directives.

**File:** `accounts.hledger`

### Task 3: Create Main Journal & Year File

**Objective:** Write `brewbooks.hledger` (root include file) and empty `2026.hledger`.

`brewbooks.hledger`:
```hledger
; BrewBooks — Cafe Accounting Journal
; Accrual basis, USD
; https://hledger.org

include accounts.hledger
include 2026.hledger
```

`2026.hledger`:
```hledger
; BrewBooks 2026 Transactions
; Auto-generated entries from invoice processing appear below.

```

### Task 4: Create Config Files

**Objective:** Write `config/vendor_map.yaml` and `config/settings.yaml`.

`config/settings.yaml`:
```yaml
inbox_id: "hermes-ishan@agentmail.to"
api_key_path: "~/.config/agentmail/api_key"
journal_file: "2026.hledger"
invoice_dir: "invoices"
processed_file: "data/processed_messages.json"
currency: "USD"
accounting_method: "accrual"
```

### Task 5: Build the Inbox Check Script

**Objective:** Bash script (no Python deps) that polls AgentMail for new messages, filters against already-processed IDs, and outputs JSON summary to stdout.

**File:** `scripts/check_inbox.sh`

**Logic:**
1. Read API key from `~/.config/agentmail/api_key`
2. `curl` GET /inboxes/{inbox_id}/messages
3. Use `node` (available via npm) or `jq` to:
   - Filter messages not in `data/processed_messages.json`
   - Output JSON array of new messages: `[{id, from, subject, date, has_attachments}]`
4. Empty array `[]` = nothing to do

Uses Node.js for JSON processing since npm is available.

### Task 6: Set Up the Hermes Cron Job

**Objective:** Create a Hermes cron job running every 15 minutes.

**Configuration:**
- **Schedule:** `*/15 * * * *`
- **Pre-check script:** `scripts/check_inbox.sh`
- **Working directory:** `/home/ishan/work/hack/accounting/brewbooks`
- **Toolsets:** `terminal`, `file`, `vision` (vision for PDF parsing)

**Cron prompt** (self-contained — the agent has NO memory of this conversation):
```
You are BrewBooks, an automated bookkeeper for a cafe.

CONTEXT:
- Working directory: /home/ishan/work/hack/accounting/brewbooks
- hledger journal: brewbooks.hledger (includes 2026.hledger where transactions go)
- Vendor mapping: config/vendor_map.yaml
- Settings: config/settings.yaml
- Processed message tracker: data/processed_messages.json
- Accrual basis accounting, USD

The check_inbox.sh script output is injected below. If the output shows an empty
array [] or "no new messages", respond "No new invoices." and stop.

For EACH new message:

1. DOWNLOAD ATTACHMENTS
   API_KEY=$(cat ~/.config/agentmail/api_key)
   Use the AgentMail API to get message details and download PDF attachments:
   - GET https://api.agentmail.to/v0/inboxes/{inbox_id}/messages/{message_id}
   - Attachments are in the message response. Download each PDF.
   - Save to: invoices/YYYY-MM/sanitized-vendor-name-YYYY-MM-DD.pdf
   - Create the month directory if needed.

2. PARSE THE PDF
   Use vision_analyze on the downloaded PDF to read the invoice contents.
   Extract: vendor name, invoice number, invoice date, due date, line items,
   subtotal, tax, total amount.

3. CATEGORIZE
   Read config/vendor_map.yaml. Match vendor name (case-insensitive, partial match OK).
   If no match, classify based on what was purchased:
   - Food items → expenses:cogs:food
   - Coffee/beverage supplies → expenses:cogs:beverage
   - Cups/packaging → expenses:cogs:packaging
   - Cleaning → expenses:supplies:cleaning
   - Unknown → expenses:miscellaneous

4. APPEND TRANSACTION
   Append to 2026.hledger in this exact format (4-space indent, two spaces before amounts):

   YYYY-MM-DD * "Vendor Name" | "Invoice #XXXXX"
       account:name                          $AMOUNT
       liabilities:accounts-payable         $-TOTAL

   If tax is broken out separately, add a tax line.
   Ensure amounts balance to zero.

5. VALIDATE
   Run: hledger -f brewbooks.hledger check
   If it fails, fix the transaction and retry.

6. MARK PROCESSED
   Read data/processed_messages.json, append the message ID, write back.

7. REPORT
   Summarize what was processed: vendor, amount, account, invoice file path.
```

### Task 7: Initial Git Commit

```bash
cd /home/ishan/work/hack/accounting/brewbooks
git add -A
git commit -m "feat: initialize BrewBooks cafe accounting system"
```

### Task 8: End-to-End Test

Send a test invoice email to hermes-ishan@agentmail.to and either:
- Wait for the cron job to fire, or
- Trigger manually with `hermes cron run <job_id>`

Verify:
- PDF saved to `invoices/2026-04/`
- Transaction in `2026.hledger`
- `hledger -f brewbooks.hledger bal` shows the entry
- Message ID in `processed_messages.json`

---

## Future Enhancements (Not Now)

- **Payment tracking:** Record bill payments (debit AP, credit bank)
- **Revenue entry:** POS integration or daily sales entry
- **Monthly close:** Automated P&L and balance sheet reports
- **Receipt OCR:** Photo receipts from phone → same pipeline
- **Multi-year:** Auto-create new year files on Jan 1
- **Bank reconciliation:** Match statements against journal
- **hledger-web:** Browser-based reporting dashboard
- **Email notifications:** Send weekly financial summary to owner
