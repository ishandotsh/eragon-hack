#!/usr/bin/env bash
# BrewBooks — Inbox Check Script
# Polls AgentMail for new messages, filters out already-processed ones,
# and outputs JSON array of new messages to stdout.
#
# Used as a Hermes cron pre-check script.
# Exit 0 with JSON output = agent processes it.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

API_KEY=$(cat ~/.config/agentmail/api_key)
INBOX_ID="hermes-ishan@agentmail.to"
PROCESSED_FILE="$PROJECT_DIR/data/processed_messages.json"

# Ensure processed file exists
if [ ! -f "$PROCESSED_FILE" ]; then
    echo '[]' > "$PROCESSED_FILE"
fi

# Fetch recent messages (last 20)
MESSAGES=$(curl -s "https://api.agentmail.to/v0/inboxes/${INBOX_ID}/messages?limit=20" \
    -H "Authorization: Bearer $API_KEY")

# Use node to filter new messages and output summary
node -e "
const messages = JSON.parse(process.argv[1]);
const processed = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));

const processedSet = new Set(processed);

// Filter: received (not sent), not already processed
const newMessages = (messages.messages || [])
    .filter(m => {
        const isReceived = m.labels && m.labels.includes('received');
        const notProcessed = !processedSet.has(m.message_id);
        return isReceived && notProcessed;
    })
    .map(m => ({
        message_id: m.message_id,
        thread_id: m.thread_id,
        from: m.from,
        subject: m.subject,
        date: m.timestamp,
        preview: m.preview || ''
    }));

console.log(JSON.stringify(newMessages, null, 2));
" "$MESSAGES" "$PROCESSED_FILE"
