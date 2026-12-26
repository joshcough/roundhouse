-- | Story #322: Changes on a Work or MRs row. An opened Work row with a worktree or branch and a live MRs row from a
-- | branch of its own have a Changes button (AC1); the tap reads GET /v1/diff once; the sheet lists the files with
-- | their +/- counts, hidden secrets and too-big files said in words (AC1, AC4); a file shows its rows with their
-- | numbers (AC2); a line or the file takes a comment and Send's one message names the worker or MR, the file and the
-- | line (AC3).
module Test.DiffSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (getJson)
import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Change (Change, decodeChangesPage)
import Bridge.Types.Diff (Comment, DiffSheet, Loadable(..), decodeDiffFile, decodeDiffList)
import Component.AgentsHelpers (WorkView)
import Component.AgentsPanel as AgentsPanel
import Component.ChangesPanel as ChangesPanel
import Component.DiffHelpers (agentDiffTarget, canSave, changeDiffTarget, changeDiffable, chipLabel, diffQuery, dropComment, factsLine, hunkWords, reviewMessage, saveComment, waitingCount)
import Component.DiffPanel as DiffPanel
import Component.Refs (refCtx)
import Data.Array (catMaybes, elem, index, length, replicate)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (joinWith)
import Data.String.CodeUnits (fromCharArray)
import Data.Tuple (snd)
import Foreign.Object as FO
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

row :: String -> String -> String -> Maybe Agent
row id worker extra = parse ("""{"id": """ <> show id <> """, "label": "Fix the form", "state": "running", "worker": """ <> show worker <> """, "startedAt": 0, "show": {"group": "working", "kind": "working", "tone": "blue", "line": "Working", "step": false}""" <> extra <> "}") >>= decodeAgent

agentFacts :: Array Agent -> Array String -> Array String
agentFacts = agentFactsD M.empty

agentFactsD :: M.Map String Int -> Array Agent -> Array String -> Array String
agentFactsD drafts agents open = htmlFacts (AgentsPanel.render [] { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now: 0.0, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open, images: M.empty, changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, ask: { now: 0.0, asking: [] }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: drafts, changeOne: "MR" })

changes :: Array Change
changes = fromMaybe []
  ( parse
      """{"last": 1, "changes": [
  {"id": "o/p#3", "ref": "#3", "repo": "o/p", "title": "Add the form", "state": "open", "source": "form", "target": "main", "role": "mine", "depth": 0},
  {"id": "o/p#4", "ref": "#4", "repo": "o/p", "title": "Merged one", "state": "merged", "source": "old", "target": "main", "role": "mine", "depth": 0},
  {"id": "o/p#5", "ref": "#5", "repo": "o/p", "title": "A fork", "state": "open", "source": "main", "target": "main", "role": "review", "depth": 0},
  {"id": "o/p#6", "ref": "#6", "repo": "o/p", "title": "No branch", "state": "open", "role": "mine", "depth": 0}]}""" >>= decodeChangesPage <#> _.changes.items
  )

changeFacts :: Array String
changeFacts = htmlFacts (ChangesPanel.render { autofix: { top: Nothing, open: false, editable: true, sending: [], error: Nothing }, empty: "none", changes, checkedAt: Nothing, now: 0.0, filter: "", showEnded: true, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: FO.empty, handledBy: FO.empty, diffDrafts: FO.empty })

target :: { kind :: String, id :: String, label :: String, ref :: String, repo :: String, branch :: String }
target = { kind: "agent", id: "a1", label: "Fix the form", ref: "", repo: "p", branch: "form" }

listJson :: String
listJson =
  """{"mode": "worktree", "branch": "form", "base": "main", "asOf": 0, "more": 2, "total": {"files": 6, "added": 14, "removed": 3},
  "files": [{"path": ".env", "status": "added", "hidden": true},
            {"path": "big.txt", "added": 2500, "removed": 0, "binary": false, "status": "added", "tooBig": true},
            {"path": "src/Form.purs", "added": 12, "removed": 3, "binary": false, "status": "changed"},
            {"path": "notes.txt", "added": 2, "removed": 0, "binary": false, "status": "added", "untracked": true}]}"""

fileJson :: String
fileJson =
  """{"path": "src/Form.purs", "added": 1, "removed": 1, "binary": false, "status": "changed",
  "lines": [{"k": "h", "t": "@@ -2,3 +2,3 @@"}, {"k": "c", "o": 2, "n": 2, "t": "keep"}, {"k": "r", "o": 3, "t": "old line"}, {"k": "a", "n": 3, "t": "new line"}]}"""

sheetWith :: (DiffSheet -> DiffSheet) -> DiffSheet
sheetWith f = f { target, list: maybe Reading Got (parse listJson >>= decodeDiffList), file: Nothing, editing: Nothing, sending: false, sent: 0, error: Nothing, discardAsk: false, deleteAsk: Nothing }

draw :: DiffSheet -> Array Comment -> Array String
draw s cs = htmlFacts (DiffPanel.sheet Nothing { sheet: s, comments: cs })

has :: Array String -> String -> Boolean
has f x = elem x f

spec :: Spec Unit
spec = describe "Changes on a Work or MRs row (story #322)" do
  it "AC1: an opened Work row with a worktree or a branch has Changes; closed, none to read, or a job: none" do
    let
      rows = catMaybes [ row "a1" "agent" """, "worktree": "/made/up/wt", "branch": "form"""", row "a2" "agent" "", row "a3" "agent" """, "branch": "fix"""", row "j1" "job" """, "branch": "x"""" ]
      f = agentFacts rows [ "a1", "a2", "a3", "j1" ]
    map (has f) [ "testid=ai.agents.changes.a1", "testid=ai.agents.changes.a2", "testid=ai.agents.changes.a3", "testid=ai.agents.changes.j1" ] `shouldEqual` [ true, false, true, false ]
    has (agentFacts rows []) "testid=ai.agents.changes.a1" `shouldEqual` false
  it "AC1: an MRs row has Changes while open and from its own branch; merged, a fork's, or no branch: none" do
    map (has changeFacts) [ "testid=ai.changes.diff.o/p#3", "testid=ai.changes.diff.o/p#4", "testid=ai.changes.diff.o/p#5", "testid=ai.changes.diff.o/p#6" ] `shouldEqual` [ true, false, false, false ]
    map changeDiffable changes `shouldEqual` [ true, false, false, false ]
  it "the tap reads GET ../v1/diff once, its ids and paths percent-encoded to the relay's characters" do
    let ct = maybe target changeDiffTarget (changes `index0` 0)
    diffQuery ct (Just "src/a b(1)!.ts") `shouldEqual` "../v1/diff?change=o%2Fp%233&file=src%2Fa%20b%281%29%21.ts"
    diffQuery target Nothing `shouldEqual` "../v1/diff?agent=a1"
    (snd (runMock (world []) (getJson (diffQuery target Nothing)))).calls `shouldEqual` [ "GET ../v1/diff?agent=a1" ]
  it "AC1/AC4: the list says its counts and base; a secret is named, never opened; too big says so with its counts" do
    let f = draw (sheetWith identity) []
    map (has f)
      [ "text=Changes: "
      , "text=Fix the form"
      , "text=6 files · +14 −3 · against main · uncommitted work included"
      , "text=Form.purs"
      , "text=src/"
      , "text=+12"
      , "text=−3"
      , "text=not shown: may hold secrets"
      , "text=too big to show here"
      , "text=+2500"
      , "text=new, not committed"
      , "text=and 2 more files not listed"
      , "testid=board.diff.file.src/Form.purs"
      , "text=Tap a file to read its changes and comment on a line."
      ] `shouldEqual` replicate 14 true
    map (\l -> factsLine l) (decodeList listJson) `shouldEqual` [ "6 files · +14 −3 · against main · uncommitted work included" ]
  it "AC2: a file shows its rows with their numbers, its hunk header, and the file's comment button" do
    let
      f = draw (sheetWith _ { file = Just { path: "src/Form.purs", view: maybe Reading Got (parse fileJson >>= decodeDiffFile) } }) []
    map (has f) [ "testid=board.diff.back", "testid=board.diff.fileComment", "text=From line 2", "testid=board.diff.line.new.2", "testid=board.diff.line.old.3", "testid=board.diff.line.new.3", "text=old line", "text=new line" ] `shouldEqual` replicate 8 true
  it "AC3: a tapped line opens its box; a saved comment shows under it with Edit and Delete; the foot sends them" do
    let
      a = { file: "src/Form.purs", line: Just { n: 3, side: "new" }, quote: "+new line" }
      fileS = _ { file = Just { path: "src/Form.purs", view: maybe Reading Got (parse fileJson >>= decodeDiffFile) } }
      editing = draw (sheetWith (fileS >>> _ { editing = Just { anchor: a, text: "why?" } })) []
      cs = saveComment a "why?" []
      saved = draw (sheetWith fileS) cs
    map (has editing) [ "testid=board.diff.box", "testid=board.diff.save", "testid=board.diff.cancel" ] `shouldEqual` [ true, true, true ]
    map (has saved) [ "testid=board.diff.comment.src/Form.purs:new:3", "text=why?", "testid=board.diff.edit", "testid=board.diff.delete", "text=Send 1 comment", "testid=board.diff.discard" ] `shouldEqual` replicate 6 true
    length (dropComment "src/Form.purs:new:3" cs) `shouldEqual` 0
    length (saveComment a "" cs) `shouldEqual` 0
    map _.text (saveComment a "changed" cs) `shouldEqual` [ "changed" ]
  it "AC3: Send's one message names the worker and branch, each file and line, a removed line and a file comment, sorted" do
    let
      cs = saveComment { file: "b.mjs", line: Nothing, quote: "" } "split this" (saveComment { file: "a.mjs", line: Just { n: 17, side: "old" }, quote: "-  if (!ok) return null" } "keep this check" (saveComment { file: "a.mjs", line: Just { n: 42, side: "new" }, quote: "+  run()" } "why is this sync?\nand here" []))
    reviewMessage target cs `shouldEqual` joinWith "\n"
      [ "Review of worker \"Fix the form\" (branch form), 3 comments:"
      , "- a.mjs:17 (removed line): keep this check"
      , "  > -  if (!ok) return null"
      , "- a.mjs:42: why is this sync?"
      , "  and here"
      , "  > +  run()"
      , "- b.mjs (file): split this"
      ]
    reviewMessage (maybe target changeDiffTarget (changes `index0` 0)) [ { file: "x.ts", line: Nothing, quote: "", text: "ok" } ] `shouldEqual` "Review of PR #3 \"Add the form\" (o/p, branch form), 1 comment:\n- x.ts (file): ok"
    (agentDiffTarget { id: "a9", label: "W", repo: Nothing, branch: Nothing }).branch `shouldEqual` ""
  it "AC3: a comment that would pass one message's limit is refused before Save" do
    let
      long = fromCharArray (replicate 1000 'x')
      cs = foldlN 19 (\i acc -> saveComment { file: "f.txt", line: Just { n: i, side: "new" }, quote: "" } long acc) []
    canSave target { file: "f.txt", line: Just { n: 99, side: "new" }, quote: "" } "short" cs `shouldEqual` false
    canSave target { file: "f.txt", line: Just { n: 99, side: "new" }, quote: "" } "short" [] `shouldEqual` true
  it "a failed send keeps the comments and says so; a sent one says it went" do
    let cs = saveComment { file: "a", line: Nothing, quote: "" } "x" []
    map (has (draw (sheetWith _ { error = Just "the bridge is not answering" }) cs)) [ "testid=board.diff.sendError", "text=Try again" ] `shouldEqual` [ true, true ]
    has (draw (sheetWith _ { sent = 2 }) []) "text=Sent 2 comments to chat as one message. Claude reads it there and passes it on to the agent." `shouldEqual` true
    has (draw (sheetWith _ { sent = 2 }) []) "testid=board.diff.toChat" `shouldEqual` true
  it "UI review: no foot until there is something to send; Send counts a typed box; Delete asks first" do
    let
      a = { file: "src/Form.purs", line: Just { n: 3, side: "new" }, quote: "" }
      b = { file: "src/Form.purs", line: Just { n: 2, side: "new" }, quote: "" }
      cs = saveComment a "one" (saveComment b "two" [])
    has (draw (sheetWith identity) []) "testid=board.diff.foot" `shouldEqual` false
    waitingCount target (Just { anchor: { file: "x", line: Nothing, quote: "" }, text: "typed" }) cs `shouldEqual` 3
    waitingCount target (Just { anchor: a, text: "edited" }) cs `shouldEqual` 2
    waitingCount target (Just { anchor: { file: "x", line: Nothing, quote: "" }, text: "  " }) cs `shouldEqual` 2
    has (draw (sheetWith _ { editing = Just { anchor: { file: "x", line: Nothing, quote: "" }, text: "typed" } }) cs) "text=Send 3 comments" `shouldEqual` true
    let fileS = _ { file = Just { path: "src/Form.purs", view: maybe Reading Got (parse fileJson >>= decodeDiffFile) } }
    map (has (draw (sheetWith (fileS >>> _ { deleteAsk = Just "src/Form.purs:new:3" })) cs)) [ "text=Delete this comment?", "testid=board.diff.deleteKeep", "testid=board.diff.deleteYes" ] `shouldEqual` [ true, true, true ]
  it "UI review: a closed Work row with comments waiting says how many; hunk heads in words" do
    let rows = catMaybes [ row "a1" "agent" """, "worktree": "/made/up/wt", "branch": "form"""" ]
    has (agentFactsD (M.singleton "a1" 2) rows []) "text=2 unsent comments" `shouldEqual` true
    has (agentFactsD (M.singleton "a1" 2) rows [ "a1" ]) "testid=ai.agents.changes.a1" `shouldEqual` true
    chipLabel 0 `shouldEqual` "Changes"
    hunkWords "@@ -1,6 +3,8 @@ fn main" `shouldEqual` "From line 3 · fn main"
    hunkWords "@@ -1 +1 @@" `shouldEqual` "From line 1"
    hunkWords "Binary files differ" `shouldEqual` "Binary files differ"
  where
  index0 xs i = index xs i
  decodeList s = catMaybes [ parse s >>= decodeDiffList ]
  foldlN n f z = go 1 z
    where
    go i acc = if i > n then acc else go (i + 1) (f i acc)
