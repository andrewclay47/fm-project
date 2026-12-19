# Frame extraction spec (for /update-from-video subagents)

You are reading screenshots of Football Manager 27 (FC Andorra save, 1920x1080). Your job is to turn
each frame into JSON **exactly as shown on screen**. Do not calculate, infer, round or fill in anything
that is not visible.

## Rules
- Copy text exactly, including accents (Adrián Sáenz, Almería, Córdoba). If a name is cut off ("F. Vare..."),
  copy it with the `…` and add an `uncertain` entry.
- Copy numbers exactly. Keep money, percentages and dates as the on-screen **strings** ("$6M - $7.2M",
  "85%", "6/30/2034", "Sun 18 Jan 2032"). Use JSON numbers only for plain integers and decimals
  (goals 5, rating 6.84, xG 2.85).
- A cell showing "-" is `null`. A cell you can't read (blurred, covered by the cursor or a tooltip) is also
  `null`, plus an `uncertain` entry `{ "field": "<row name>.<column>", "reason": "…" }`.
- Copy rank cells exactly ("1st", "=", "19th"); the merge step resolves "=".
- Include every row that is visible, including partly visible rows at the top or bottom, but put a row
  in `uncertain` if any of its cells are clipped.
- Ignore open dropdown menus and tooltips, but report the rows they hide as uncertain.
- If two frames in your batch show the same rows, still output both. The merge step dedupes.

## Output file
Write one JSON file to the path you're given:
```json
{ "frames": [ { "file": "frames/f027_t0039.00.png", "screen": "leagueTable", "data": { ... }, "uncertain": [] } ] }
```
`screen` is one of the types below. If a frame is a different screen from the one it was labelled as,
use the correct type. Use `"other"` (with `data: { "description": "…" }`) for screens not listed here.

## Screen types and `data` shapes

### squad (Squad > Players list; any custom view)
```json
{ "view": "obs 1", "columns": ["Inf", "Player", "Age", "Best Pos", "Transfer Value", "Apps", "Goals", "..."],
  "rows": [ { "Player": "Wassim Slama", "Inf": "IPR", "Age": 23, "Best Pos": "M (C)", "Transfer Value": "$2.5M - $3.7M",
              "Apps": "16 (3)", "Goals": 2, "...": "..." } ] }
```
Use the column headers exactly as printed (including truncated ones like "Shut..." or "Average R..."). Leave out
icon-only columns (selection checkbox, progress sparkline, star ratings). For "Ability"/"Potential" stars, write the
number of stars as a decimal (3.5). Also add `"positionButtons"`: the green formation-slot buttons above the table
(GK, DCR, DC, …), left to right, if they're visible. The "Inf" column holds status tags (Spt, Wnt, Inj, FtT, Unr, Ret, Lst, IPR,
Unh); copy the text or use null. The first column on the General view is the selected tactic slot (S6, D (C),
ST (C), WB (L), "-"): put it under the key "Selection".

### leagueTable (Competition > League Table)
```json
{ "competition": "Second Division", "season": "Current Season",
  "rows": [ { "pos": 1, "team": "Cartagena", "move": "up|down|same", "pld": 24, "w": 17, "d": 2, "l": 5,
              "gf": 51, "ga": 29, "gd": 22, "pts": 53, "form": "WWLWW" } ],
  "matches": [ { "date": "Saturday January 24th 2032", "home": "F.C. Andorra", "away": "Levante B", "time": "18:00" } ],
  "results": [ { "date": "Sunday January 18th 2032", "home": "Zaragoza", "away": "Elche", "homeGoals": 3, "awayGoals": 1 } ],
  "predicted": [ { "pos": 1, "team": "Vigo" } ],
  "notes": ["A. Bilbao B cannot gain promotion."] }
```
Form icons: green = W, grey = D, red = L, oldest first (left to right). If you can't tell the colours apart, set form to null.

### playerStats (Competition > Stats > Player Stats, one category per frame)
```json
{ "category": "Goals", "group": "Attacking", "columns": ["Pos", "Player", "Team", "Nation", "Gls", "Apps", "Mins/Gl"],
  "rows": [ { "rank": "1st", "player": "Oscar Albiol", "team": "Cartagena", "nation": "ESP",
              "values": { "Gls": 14, "Apps": 21, "Mins/Gl": 131.5 } } ],
  "sidebar": [ { "category": "Possession Won", "leader": "Midana Djaló, Barcelona B", "value": "294" } ] }
```
`category` is the big heading above the table. `group` is the sidebar section heading (Attacking, Defending, ...)
if you can see it. `sidebar` lists the category cards visible in the left column with their leader line. These are
free extra data: include every visible card.

### teamStats (Competition > Stats > Team Stats)
```json
{ "category": "Expected Goals Underperformance", "group": "Attacking", "columns": ["Pos", "Team", "xG-UP", "Gms", "Gls", "League Pos"],
  "rows": [ { "rank": "1st", "team": "Leonesa", "values": { "xG-UP": -8.68, "Gms": 24, "Gls": 20, "League Pos": 17 } } ],
  "sidebar": [ { "category": "Goals", "leader": "Cartagena", "value": "51" } ] }
```

### fixtures (Portal/Calendar > Fixtures schedule)
```json
{ "season": "Season 2031/32",
  "rows": [ { "date": "Mon 3 Nov 2031", "time": "20:30", "opponent": "Leganés", "venue": "H",
              "result": "1-1", "resultIcon": "win|draw|loss|null", "competition": "Second Division" } ],
  "nextMatch": { "date": "Saturday January 24th 2032", "competition": "Second Division", "stadium": "Estadi de la FAF",
                 "home": "F.C. Andorra", "away": "Levante B", "time": "18:00", "weather": "Strong Wind, Wet 32°F",
                 "teamNews": { "ours": ["Merchas Doski ineligible"], "theirs": ["Biel Gutiérrez out (hamstring strain)"] } },
  "previousMeetings": [ { "date": "8/20/31", "venue": "A", "competition": "SD2", "result": "2-0", "resultIcon": "loss" } ] }
```
Copy "result" exactly as printed, including suffixes like "2-2 p" (penalties) or "a.e.t.". Result icons: filled green
circle = win, half circle = draw, empty red ring = loss.

### tactics (Tactics > Overview)
```json
{ "tacticName": "fc andorra 3-3-2-2 route one", "style": "Custom", "mentality": "Cautious",
  "pitch": [ { "number": 9, "name": "Lima", "roles": ["TF", "OCF"], "x": 0.33, "y": 0.1 } ],
  "rows": [ { "selection": "GK", "ipRole": "GK", "oopRole": "GK", "age": 28, "player": "F. Vare…", "positions": "GK",
              "inf": null, "apps": "25", "goals": 0, "assists": 0, "avRating": 6.76 } ],
  "subs": [ { "slot": "S1", "name": "Olivar", "positions": "GK" } ],
  "positionButtons": ["GK", "DCR", "DC", "DCL", "WBR", "DMC", "WBL", "MCR", "AMCL", "STCR", "STCL"] }
```
`pitch`: one entry per player on the pitch graphic, with x (0 = left touchline, 1 = right) and y (0 = attacking end at
the top, 1 = own goal) as rough fractions of the pitch box. `positionButtons` are the green slot buttons on the squad
screen if visible (they name the formation slots).

### portal (Portal > Overview / club home)
```json
{ "messages": [ { "from": "Albert Torner", "tag": "Injuries", "subject": "Víctor Manuel Hernández injured", "time": "13:54" } ],
  "news": [ { "headline": "F.C. Andorra lose Ndjantou through injury", "summary": "…", "when": "45m ago", "tag": "Injuries" } ],
  "fixtures": [ { "date": "1/24/32", "club": "Levante B", "venue": "H", "result": null, "competition": "SD2" } ],
  "nextOpponent": { "name": "Levante B", "venue": "H", "when": "In 6 days", "position": "21st in Spanish Second Division",
                    "form": "WLLL", "formation": "4-4-2" },
  "transferBudget": { "available": "$3.21M", "spent": "$2.88M" },
  "payrollBudget": { "available": "$4.71M p/a", "spending": "$10.14M p/a" },
  "playerHighlights": [ { "label": "Highest Average Rating", "player": "Clifford Nana", "value": "7.53" } ],
  "table": [ { "pos": 1, "team": "Cartagena", "pld": 24, "w": 17, "l": 5, "gd": 22, "pts": 53 } ] }
```
Include any other panels as extra keys (e.g. `"dataHub": "We are performing above average statistically."`).

### clubOverview / playerProfile / finances / transfers / inbox / other
Use the closest matching structure: an object of labelled sections, each a list of `{label, value}` or table rows
`{column: value}`. For **finances** prefer keys `balance`, `transferBudget`, `wageBudget`, `wageBill`. For **transfers**
use rows `{ "date", "player", "from", "to", "fee" }`. For a **playerProfile** include `name`, `position`, `age`,
`nationality`, `value`, `contract`, `wage`, and season stats as `{column: value}`.

Every frame also gets a top-level `"inGameDate"` when the date in the top bar ("SUN 1/18/2032") is visible.
