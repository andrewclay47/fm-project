---
description: Read the newest FM walkthrough video in ./videos and update data/stream-data.json, facts and changes
argument-hint: "[optional path to a specific video]"
---

# /update-from-video

Update the stream data from the newest Football Manager walkthrough video. Work through the steps in
order and stop to tell me if any step fails. Never invent a value: anything you can't read is left empty
and flagged. All commands run from the repo root. They work in both PowerShell and bash.

Video to use: $ARGUMENTS (if empty, the newest file under `./videos`).

## 1. Extract and classify frames
```
npm run frames -- --classify --out .frames
```
Add `--video "<path>"` if a video was given above. This runs ffmpeg (scene changes plus about 2 fps), drops
blurry and near-duplicate frames, then uses local OCR to label each frame's screen type and drop repeats.
It prints the folder (`.frames`). Then read `.frames/manifest.json` and tell me in one line how many frames
of each screen type were found (`screens`). If `squad`, `leagueTable` or `fixtures` is missing, warn me
that the update will be incomplete.

## 2. Read the frames with subagents
```
node scripts/batches.js .frames
```
This writes `.frames/batches.json`: groups of at most 12 frames of one screen type, each with an `output` path.

For **every** batch, launch a subagent (Task/Agent tool, general-purpose). Run up to 4 at a time in parallel.
Each subagent gets this prompt, with the placeholders filled in:

> Read `scripts/extract-spec.md` and follow it exactly. Then open each of these Football Manager screenshots
> with the Read tool: <list of absolute file paths from the batch>. They were labelled `<screen>` by OCR
> (correct the label if it's wrong). Write the extraction JSON for all of them to `<output path>` using the
> Write tool, then reply with only "done: N frames" or the problem you hit. Copy what's on screen: no maths,
> no guesses. Anything unreadable is null plus an `uncertain` entry.

Don't read the frames yourself in the main conversation (it would fill up the context), except to look at a
single frame when a subagent reports a problem or a flag below needs checking.

When all batches are done, check that every `output` file exists and parses as JSON. Re-run any batch that's missing.

## 3. Merge and validate
```
node scripts/merge-validate.js .frames
```
This merges scrolled lists, dedupes, maps everything onto the v1 schema (`src/schema/stream-data.schema.json`)
and runs the checks: table points = 3W + D, played = W + D + L, GD = GF − GA, positions 1..N, no negative
stats, and nothing that only goes up (goals, apps, minutes) going down compared with the last snapshot in
the same season. It prints errors and warnings.

For each **error**, open the frame named in the flag (`.frames/<frame>`) and check the value yourself. If the
extraction was wrong, fix it in the batch's JSON file in `.frames/extract/` and run step 3 again. If the screen
really shows it (e.g. a points deduction), leave it: the flag goes to the review page. Don't change values
to make checks pass.

## 4. Write the snapshot
```
node scripts/commit-snapshot.js .frames
```
This archives the previous `data/stream-data.json` into `data/history/`, writes the new snapshot and
`data/flags.json`, refreshes the predicted XI from the tactics screen (unless I edited it on the phone),
regenerates `data/facts.json` with the deterministic fun-facts engine, and writes `data/changes.md`.
(`npm run facts` regenerates the facts alone, keeping any flavour lines.)

## 5. Optional flavour lines
Read `data/changes.md` and `data/facts.json`. You may add **up to 3** "flavour" lines in the same style
as the facts: short, punchy English, under 90 characters, calling the club "Andorra", using players'
names rather than pronouns. Each one must be based only on facts already in those files: no new
numbers, no invented events. Add them with:
```
node scripts/add-flavour.js "line one" "line two" "line three"
```
They're stored with `"source": "claude-flavour"` so I can turn them off (`config.json` → `facts.flavour`).
Skip this step if nothing fun stands out.

## 6. Finish
- Print a short summary: in-game date, league position and points, new results since last time, the top
  3 fun facts, and the number of flagged values (errors first). Tell me to check the **Review** tab on the
  control panel before going live.
- Delete the temp frames: `node -e "require('fs').rmSync('.frames',{recursive:true,force:true})"`
- Ask me whether to tidy the videos folder in git (keep only this video, commit it). If I say yes, run
  `node scripts/rotate-video-git.js "<video path>"` and show me its output (it doesn't push unless I ask).
- Ask me whether to publish this update to the public save hub. If I say yes, commit the changed data
  (`git add data chants.json`, message "Update from video: <in-game date>") and push to `main`: Vercel rebuilds the
  hub from `vercel.json` in about a minute. Never add `secrets.json` or `videos/` here (the video has its own step
  above). The local hub at /hub updates by itself either way.
