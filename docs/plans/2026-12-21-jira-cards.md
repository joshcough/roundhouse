# Work column cards headed by Jira key (story #359)

Follow-up to #282 (docs/plans/2026-12-18-work-by-ticket.md). Agents on a Jira setup work on Jira tickets (PROJ-126), not
GitHub stories: their card reads "To-do #433 <title>" or they fall into Other. The owner wants the card headed by the
Jira key, linked to Jira, and agents and to-dos with one key on one card. Board only: the bridge already serves every
fact needed (agent `label` and `brief` (8 KB), to-do `title` and `ext`, the Jira poll's `host` and rows).

## 1. Which key (AC1)

Pure functions next to `namesKey` in Component.JiraGraph, so the Jira tab's graph and the Work cards share one module:
- `leadingKey :: String -> Maybe String`: a title that starts with a Jira key (optional `[`, then `[A-Z][A-Z0-9_]+-[1-9][0-9]*`,
  then end or a non-word character: "PROJ-126 fix", "[PROJ-126] fix", "PROJ-126: fix"). Uppercase only, project part
  at least 2 characters, so "a-1 thing" or "Fix PROJ-126" do not count (a key later in a title is too loose for grouping).
- `briefTicket :: String -> Maybe String`: the first brief line "Ticket: <KEY>" ("Ticket" any case, optional leading
  "- " or "* ", key any case, returned uppercase).
- `agentJiraKey a = briefTicket a.brief <|> leadingKey a.label`.
- `todoJiraKey t`: its ext `issue:jira:<host>/KEY` (an Assigned-to-me row), else `leadingKey t.title`.

Agreement with the graph (`jiraWork`): `namesKey K` holds for any label/brief/title these find K in, and the ext rule is
the graph's `isTicket`, so whatever a card puts under K the graph lists under K too. A test checks it on the seed.

## 2. ticketOf (AgentsHelpers)

`Ticket` gains kind "jira": `{key: "jira:PROJ-126", kind: "jira", ref: "PROJ-126", num: 0, todos}`. Rules, first wins:
1. own story (unchanged); 2. NEW own Jira key (`agentJiraKey`); 3. own to-dos; 4. the to-do it works (`work.agent`);
5. parent walk (unchanged). `lift`: a to-do ticket lifts to its story (unchanged), else to its Jira key (`todoJiraKey`
of that to-do), keeping `todos`. So an agent with "Ticket: PROJ-126" and another on to-do #433 "PROJ-126 ..." share the
card `jira:PROJ-126` (AC3); a reviewer started by either joins it through the parent walk. Keys compare uppercased.

## 3. The header (AC2)

- `ticketName` for jira: the key ("PROJ-126"). No to-do number in the heading; the meta line keeps "To-do #433" small
  (as story cards list theirs), dropped if he objects.
- Title: the Jira poll's summary for that key, else the first card to-do's title with its leading key stripped, else none.
- Link: the poll row's `url` (safeLink), else `ticketUrl jira.host key`, else the host in any to-do's
  `issue:jira:<host>/` ext; none: the key is plain text.
- Layout for jira cards: a link inside the fold button is invalid HTML, so the head is
  `[chevron button (aria-expanded, 36/44 px)] [<a> PROJ-126 (target _blank, rel noopener)] [title (tap folds too)]`,
  then the meta. No "Open to-do" chip on a jira card (the key is the link). To-do and story cards are unchanged.
- Just finished tag: the key. testIds `ai.agents.ticket.<group>.jira:PROJ-126`, `.link`.
- AgentsPanel.Props gains `jira :: { host :: Maybe String, rows :: Array JiraRow }` from Board's `s.jira` (polled always).

## 4. Tests and proof

- board/test WorkTicketSpec: leadingKey / briefTicket cases (bracket, colon, lowercase project rejected, mid-title
  rejected), each new ticketOf rule, the to-do lift to Jira, story still beats Jira, agent + to-do same key one card,
  header name/link/title, agreement with `jiraWork`.
- seed.mjs `seedJiraGraph`: add a worker with "Ticket: ABC-12" in its brief, a to-do "ABC-12 ..." worked by another
  agent, a reviewer under one: one card ABC-12. The existing "ABC-13 bucket store" agent becomes card ABC-13.
- UI review on `board/tools/dev.mjs <spare port>` with headless Chromium, desktop and 390 px.

## 5. Risks

- A title that starts like a key but is not one ("UTF-8 cleanup"): it becomes a card named UTF-8. Rare; the card still
  works and links to Jira's not-found page. Accepted (the alternative, only keys the Jira poll knows, fails when
  Jira is not configured or the ticket is not in his lists).
- A "Ticket:" line past the brief's 8 KB clip is lost: the brief's header lines come first in practice.
