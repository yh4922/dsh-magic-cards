# DSH Magic Cards

Adds a **Magic cards** entry to the left sidebar that opens a card board. Cards are created by the AI in a session and can refresh on a schedule, raise alerts from rules, and run an action when clicked.

## How to use it

1. Click **Magic cards** in the left sidebar to open the board.
2. Click **New card**, describe what you want to see on the card or pick a template (system monitor, web page monitor, API data, feed, countdown, AI summary, local command, note), then click **Create**. The plugin opens a new session; the AI confirms the details and puts the card on the board.
3. To change a card, right-click it and choose **Edit with AI**, or choose **Settings** to edit its title, size, refresh schedule, parameters, and alert rules directly.
4. When a card shows **Needs approval**, click it, review the content, and approve.

Cards can be dragged, resized, tidied with **Auto arrange**, pinned, hidden, duplicated, and exported as JSON. The board can be filtered by tag and by project.

## What you should know

- **Where model usage is added**: the sessions that create or change cards; every refresh of an AI-refresh card; and the "start an AI session" action when an alert rule fires it. The last two share a daily limit (50 by default, adjustable in the plugin settings). Other data sources never call a model.
- **What is read and sent elsewhere**: cards fetch web pages and APIs, read local files, and run local commands according to the configuration you approved; webhook and email actions send card data to the destinations you approved. Browser scraping uses the sign-in state of the local EGO lite browser and is skipped while that browser is not running.
- **Five kinds of content need your approval**: local commands, local file paths, webhook URLs, email recipients, and custom HTML. Nothing of these runs (custom HTML is not shown) until you approve; changing the content, or a parameter it refers to, requires approval again.
- **Secrets**: tokens and passwords are entered in the card settings and stored in the DSH credentials service. They never pass through the conversation and are not included in exports.
- **Custom HTML** runs in a sandbox: it cannot reach DSH or local endpoints and cannot make ordinary network requests. The sandbox does not guarantee complete isolation, which is why custom HTML only runs after you have reviewed and approved it.
- **When the plugin is turned off**: scheduled refreshes and alerts stop and the board entry disappears. Cards, history, and settings stay in `~/.dsh/dsh-magic-cards/` and come back when the plugin is enabled again.

Verified on Windows only so far.
