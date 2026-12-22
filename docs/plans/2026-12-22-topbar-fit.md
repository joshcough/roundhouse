# The top bar fits a phone (to-do #2183, msg #2057)

The owner: the usage chip should say the percent and nothing else ("Month 91% · resets Jan 1" was the work chip); search is
the magnifying glass alone; on the iPhone the top bar did not fit.

## Measured before (dev bridge, headless Chromium, touch below 1194 px)

| width | what was on the row | what went wrong |
| --- | --- | --- |
| 390 | icon + "R…", 91%, Direct, Claude ▾, gear, search | the name cut to "R…"; "Direct · VPN" (+40 px) or the relay gauge (+80) push it over |
| 390 Huge | "Roundhouse" on a row of its own, then the controls | two rows before any notice |
| 440 | as 390 | the name cut to "Roundh…" |
| 1032 | Roundhouse, notice, "Month 91% · resets Jan 1", Direct, Claude ▾, gear, "Search", ? | fits; the chip and Search take 250 px from the notice |
| 1280 | as 1032 | fits |

## Plan

1. Chip: `planChip` gives `text` = the lead window's percent alone (week, else the first window). The colour rule
   is unchanged (bad from 90%, warn when paced ahead, over the lead and the 5-hour window); the title and aria-label
   keep the whole sentence; the popover keeps the period, the reset date, the dollars and the 5-hour row.
2. Search: the icon alone at every width, aria-label and title "Search", the gear's square, growing with Text size.
3. Phone (≤ 500 px): the wordmark is the icon alone (the name stays for a screen reader); the connection chip says the
   last part of its word ("VPN" for "Direct · VPN"; the popover and label keep all of it); the relay gauge steps aside
   (the gear's dot warns from 80%, Settings > Connection has the meter). At the larger text sizes the icon steps aside
   too and the row is 4 px gaps, 12 px sides, so the five controls share one row at 390 Huge.
4. Proof: PlanUsageSpec (chip text, no Week/5h/reset words, Search without its word, the VPN short word),
   board-touch (the phone rules), `node board/tools/header-check.mjs <port> <out> <chromium>` (the longest values at
   390 and 440, Default and Huge: one row, inside the window, nothing cut).
