-- | The board's one capability (his MonadBackend pattern): read a route, post to one, fetch a picture, let one go. The real instance
-- | is AppM's; the specs use Bridge.MockBridge.
module Bridge.MonadBridge
  ( class MonadBridge
  , getJson
  , postJson
  , getImageUrl
  , dropImageUrl
  , postShot
  , uploadShot
  , postFile
  , uploadFile
  , fileQuery
  , DroppedFile
  , Located
  , locateFiles
  , sendMessage
  , sendTap
  , sendAbout
  , sendReply
  , sendReplyTo
  , sendReplyAnswers
  , tickTodo
  , stepTodo
  , passBackTodo
  , staleTodo
  , dismissTodo
  , laterTodo
  , repeatTodo
  , laterTodos
  , groupTodo
  , priorityTodo
  , seenTodo
  , seenTodos
  , answerCard
  , decideCard
  , reactNote
  , starMessage
  , compactSession
  , resetSession
  , reportWrong
  , stopOrphan
  , stopProcesses
  , installsPost
  , resumeAgent
  , askRow
  , agentOutput
  , phonePair
  , phoneForget
  , bridgeSettingsSave
  , bridgeRestart
  , watcherPost
  , ownWatcherAdd
  , codeHostPost
  , gitlabHostPost
  , addonPost
  , tokenSwitchPost
  , autofixPost
  , pacePost
  , pacingPost
  , pacingPostBody
  , originsPost
  , tabsPost
  , storyOrderPost
  , todoOrderPost
  , dismissFinishedPost
  , chatSeenPost
  ) where

import Prelude

import Data.Foldable (foldM)
import Bridge.Api (ApiError(..))
import Data.ArrayBuffer.Types (ArrayBuffer)
import Effect (Effect)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.Either (Either(..))
import Utils.Json (arr, obj, str)
import Data.Argonaut.Core (toBoolean, toString)
import Data.String.Regex (replace) as Re
import Data.String.Regex.Flags (global) as Re
import Data.String.Regex.Unsafe (unsafeRegex) as Re
import Bridge.Types.Status (QuestionCard)
import Bridge.Types.Installs (Change, encodeChange) as Installs
import Component.CardsHelpers (answerBody)
import Control.Monad.Trans.Class (lift)
import Data.Argonaut.Core (Json, fromArray, fromBoolean, fromNumber, fromObject, fromString)
import Data.String (trim)
import Data.Int (toNumber)
import Data.Map (Map)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Halogen as H
import JSURI (encodeURIComponent)

class Monad m <= MonadBridge m where
  getJson :: String -> m (Either ApiError Json)
  postJson :: String -> Json -> m (Either ApiError Json)
  getImageUrl :: String -> m (Either ApiError String)
  dropImageUrl :: String -> m Unit
  -- | POST /v1/shot; to-do #2270: how much of it is sent goes to the first argument (0 to 1) as it goes.
  postShot :: (Number -> Effect Unit) -> String -> ArrayBuffer -> m (Either ApiError Json)
  -- | POST /v1/file?name=<his name> (story #277): any file's raw bytes as application/octet-stream.
  postFile :: (Number -> Effect Unit) -> String -> ArrayBuffer -> m (Either ApiError Json)

instance MonadBridge m => MonadBridge (H.HalogenM st act slots out m) where
  getJson p = lift (getJson p)
  postJson p b = lift (postJson p b)
  getImageUrl p = lift (getImageUrl p)
  dropImageUrl u = lift (dropImageUrl u)
  postShot f m b = lift (postShot f m b)
  postFile f n b = lift (postFile f n b)

-- | POST /v1/shot (raw PNG or JPEG bytes, declared as such): his picture becomes a file on the Mac; answers its path, the
-- | one the message's "(screenshot: <path>)" line names (Component.ShotHelpers).
uploadShot :: forall m. MonadBridge m => (Number -> Effect Unit) -> String -> ArrayBuffer -> m (Either ApiError String)
uploadShot progress mime bytes = postShot progress mime bytes <#> \r -> r >>= \j -> case obj j >>= \o -> str o "path" of
  Just p | p /= "" -> Right p
  _ -> Left BadAnswer

-- | His file's name as the query's value: encodeURIComponent, and ! ' ( ) * too, so the query is in the relay's
-- | characters (bridge/phonerelay.mjs RPC_QUERY_RE).
fileQuery :: String -> String
fileQuery n = "name=" <> Re.replace (Re.unsafeRegex "[!'()*]" Re.global) "_" (fromMaybe "file" (encodeURIComponent n))

-- | Story #277: the file kept on the Mac, as POST /v1/file answers: its path and the "(file: …)" line the message carries.
uploadFile :: forall m. MonadBridge m => (Number -> Effect Unit) -> String -> ArrayBuffer -> m (Either ApiError { path :: String, line :: String })
uploadFile progress name bytes = postFile progress name bytes <#> \r -> r >>= \j -> case obj j of
  Just o | Just p <- str o "path", Just l <- str o "line", p /= "", l /= "" -> Right { path: p, line: l }
  _ -> Left BadAnswer

-- | A file he dropped or picked, as the browser knows it (name, size in bytes, lastModified in ms).
type DroppedFile = { name :: String, size :: Number, modified :: Number }

-- | Each file's path on this Mac (Nothing: not found), which of them is a folder (the bridge's own stat), and whether
-- | Finder refused to say what is selected.
type Located = { paths :: Array (Maybe String), folders :: Array Boolean, finderRefused :: Boolean }

-- | POST /v1/board/paths (story #277; the board on the bridge's own Mac only): the dropped files' absolute paths, from
-- | Finder's selection or Spotlight. Anywhere else the bridge (or the relay's route list) refuses it.
locateFiles :: forall m. MonadBridge m => Array DroppedFile -> m (Either ApiError Located)
locateFiles fs = postJson "../v1/board/paths" body <#> \r -> r >>= \j -> case obj j of
  Just o -> Right { paths: map toString (arr o "paths"), folders: map (fromMaybe false <<< toBoolean) (arr o "folders"), finderRefused: str o "finder" == Just "refused" }
  Nothing -> Left BadAnswer
  where
  body = fromObject (O.fromFoldable [ Tuple "files" (fromArray (map one fs)) ])
  one f = fromObject (O.fromFoldable [ Tuple "name" (fromString f.name), Tuple "size" (fromNumber f.size), Tuple "modified" (fromNumber f.modified) ])

-- | POST /v1/terminal {text}: the bridge sets the app and the device; nothing else is sent.
sendMessage :: forall m. MonadBridge m => String -> m (Either ApiError Json)
sendMessage text = postJson "../v1/terminal" (fromObject (O.fromFoldable [ Tuple "text" (fromString text) ]))

-- | POST /v1/terminal {text, tap: true}: a message a button wrote, so nobody reads it as typed or dictated (#3047).
sendTap :: forall m. MonadBridge m => String -> m (Either ApiError Json)
sendTap text = postJson "../v1/terminal" (fromObject (O.fromFoldable [ Tuple "text" (fromString text), Tuple "tap" (fromBoolean true) ]))

-- | POST /v1/terminal {text, replyTo: {kind, id}} (#2013): a reply to a to-do ("todo", its number), his message ("msg") or
-- | Claude's note ("note"). Only kind and id go: the bridge checks the row exists and quotes its stored text.
sendReply :: forall m. MonadBridge m => String -> String -> Int -> m (Either ApiError Json)
sendReply text kind id = postJson "../v1/terminal" (fromObject (O.fromFoldable [ Tuple "text" (fromString text), Tuple "replyTo" (fromObject (O.fromFoldable [ Tuple "kind" (fromString kind), Tuple "id" (fromNumber (toNumber id)) ])) ]))

-- | POST /v1/terminal {text, replyTo} for any row a Reply names (reply everywhere): ChatHelpers.replyBody.
sendReplyTo :: forall m. MonadBridge m => String -> Json -> m (Either ApiError Json)
sendReplyTo text replyTo = postJson "../v1/terminal" (fromObject (O.fromFoldable [ Tuple "text" (fromString text), Tuple "replyTo" replyTo ]))

-- | Story #361: sendReplyTo for a reply on an open question, with his choice: answers true (it answers the question, which
-- | closes) or false (only a comment; it stays open).
sendReplyAnswers :: forall m. MonadBridge m => String -> Json -> Boolean -> m (Either ApiError Json)
sendReplyAnswers text replyTo answers = postJson "../v1/terminal" (fromObject (O.fromFoldable [ Tuple "text" (fromString text), Tuple "replyTo" replyTo, Tuple "answers" (fromBoolean answers) ]))

-- | A message about one to-do (#1999, "Reply" on the row): sendReply with kind "todo".
sendAbout :: forall m. MonadBridge m => String -> Int -> m (Either ApiError Json)
sendAbout text id = sendReply text "todo" id

-- | POST /v1/todos/<id>/action {action: done | undo}: the board's tick (never delete, block, unblock or order).
tickTodo :: forall m. MonadBridge m => Int -> Boolean -> m (Either ApiError Json)
tickTodo id done = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable [ Tuple "action" (fromString (if done then "done" else "undo")) ]))

-- | POST /v1/todos/<id>/action {action: step, step: n (1-based), done, value?}: a step's checkbox (to-do #295); the value is
-- | an input step's. The bridge closes the row when the last step is ticked and answers the row as it is now.
stepTodo :: forall m. MonadBridge m => Int -> Int -> Boolean -> Maybe String -> m (Either ApiError Json)
stepTodo id n done value = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable ([ Tuple "action" (fromString "step"), Tuple "step" (fromNumber (toNumber n)), Tuple "done" (fromBoolean done) ] <> maybe [] (\v -> [ Tuple "value" (fromString v) ]) value)))

-- | POST /v1/todos/<id>/action {action: pass, to: claude, text?}: "Back to Claude" on a row that waits on a step of his
-- | that is not his to do (lanes); the optional one-line reason reaches Claude.
passBackTodo :: forall m. MonadBridge m => Int -> String -> m (Either ApiError Json)
passBackTodo id text = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable ([ Tuple "action" (fromString "pass"), Tuple "to" (fromString "claude") ] <> (if text == "" then [] else [ Tuple "text" (fromString text) ]))))

-- | POST /v1/todos/<id>/action {action: stale, row, do, notBefore?}: his answer for one row a "Still want these?" row
-- | lists: "now" (do it now), "notbefore" (with a span such as "7d") or "drop".
staleTodo :: forall m. MonadBridge m => Int -> Int -> String -> String -> m (Either ApiError Json)
staleTodo id row what notBefore = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable ([ Tuple "action" (fromString "stale"), Tuple "row" (fromNumber (toNumber row)), Tuple "do" (fromString what) ] <> (if notBefore == "" then [] else [ Tuple "notBefore" (fromString notBefore) ]))))

-- | POST /v1/todos/<id>/action {action: dismiss}: hide a source's row (issue, plan, ci) until its source reports something
-- | new (to-do #255); undo (tickTodo id false) brings it back.
dismissTodo :: forall m. MonadBridge m => Int -> m (Either ApiError Json)
dismissTodo id = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable [ Tuple "action" (fromString "dismiss") ]))

-- | POST /v1/todos/<id>/action {action: later | back} (story #253): park a row in Later (it keeps whose it is), or bring it
-- | back to its owner's column.
-- | A recurring row (story #324): {action: pause | resume | drop}.
repeatTodo :: forall m. MonadBridge m => Int -> String -> m (Either ApiError Json)
repeatTodo id what = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable [ Tuple "action" (fromString what) ]))

laterTodo :: forall m. MonadBridge m => Int -> Boolean -> m (Either ApiError Json)
laterTodo id park = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable [ Tuple "action" (fromString (if park then "later" else "back")) ]))

-- | POST /v1/todos/later {ids, later} (story #358): a group's rows to Later (true) or back (false) in one call; the
-- | bridge skips a row that cannot move and answers the ones that moved.
laterTodos :: forall m. MonadBridge m => Array Int -> Boolean -> m (Either ApiError Json)
laterTodos ids park = postJson "../v1/todos/later" (fromObject (O.fromFoldable [ Tuple "ids" (fromArray (map (fromNumber <<< toNumber) ids)), Tuple "later" (fromBoolean park) ]))

-- | POST /v1/todos/<id>/action {action: group, group} (story #358): put the row in a group by name ("" takes it out).
groupTodo :: forall m. MonadBridge m => Int -> String -> m (Either ApiError Json)
groupTodo id g = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable [ Tuple "action" (fromString "group"), Tuple "group" (fromString g) ]))

-- | POST /v1/todos/<id>/action {action: priority, priority}: his priority chip (high | normal | low; the bridge marks it his).
priorityTodo :: forall m. MonadBridge m => Int -> String -> m (Either ApiError Json)
priorityTodo id p = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable [ Tuple "action" (fromString "priority"), Tuple "priority" (fromString p) ]))

-- | Catch up: POST /v1/todos/<id>/action {action: seen} (one row), POST /v1/todos/seen {ids} (Mark all seen: the rows shown).
seenTodo :: forall m. MonadBridge m => Int -> m (Either ApiError Json)
seenTodo id = postJson ("../v1/todos/" <> show id <> "/action") (fromObject (O.fromFoldable [ Tuple "action" (fromString "seen") ]))

seenTodos :: forall m. MonadBridge m => Array Int -> m (Either ApiError Json)
seenTodos ids = postJson "../v1/todos/seen" (fromObject (O.fromFoldable [ Tuple "ids" (fromArray (map (fromNumber <<< toNumber) ids)) ]))

-- | POST /v1/asks/<id> with Roundhouse's body ({answers, byIndex}); only ever for a question card.
answerCard :: forall m. MonadBridge m => QuestionCard -> Map Int (Array String) -> m (Either ApiError Json)
answerCard card a = postJson ("../v1/asks/" <> fromMaybe "" (encodeURIComponent card.id)) (answerBody card a)

-- | POST /v1/asks/<id> {decision: "allow" | "deny"}: a permission / blocked card, only on a --mac-confirm bridge. An Allow
-- | is not final here: the bridge shows its own Mac dialog and only his Allow there counts (the reply waits for it).
decideCard :: forall m. MonadBridge m => String -> Boolean -> m (Either ApiError Json)
decideCard id allow = postJson ("../v1/asks/" <> fromMaybe "" (encodeURIComponent id)) (fromObject (O.fromFoldable [ Tuple "decision" (fromString (if allow then "allow" else "deny")) ]))

-- | POST /v1/agents/<id>/wrong {} ("This is wrong", docs/plans/2026-12-11-work-reconcile.md): the bridge closes the Work
-- | row and files a to-do for Claude. The id goes raw (the bridge's allow-list takes the agent id syntax, `:` included);
-- | only ids that pass AgentsHelpers.wrongable are ever sent.
reportWrong :: forall m. MonadBridge m => String -> m (Either ApiError Json)
reportWrong id = postJson ("../v1/agents/" <> id <> "/wrong") (fromObject O.empty)

-- | POST /v1/agents/<id>/wrong {stop: true} (to-do #832): Stop on a job the bridge flags orphaned. The bridge ends the
-- | job's processes and closes the row; no to-do is filed. Story #151: on a running or paused agent row the bridge asks
-- | the main session to stop it instead (answers {queued}); any other row is refused (409).
stopOrphan :: forall m. MonadBridge m => String -> m (Either ApiError Json)
stopOrphan id = postJson ("../v1/agents/" <> id <> "/wrong") (fromObject (O.fromFoldable [ Tuple "stop" (fromBoolean true) ]))

-- | POST /v1/installs (to-do #3300): when new versions go on, a pause, or Install on what waits; answers {installs}.
installsPost :: forall m. MonadBridge m => Installs.Change -> m (Either ApiError Json)
installsPost = postJson "../v1/installs" <<< Installs.encodeChange

-- | POST /v1/processes/<id>/stop (story #569): Stop on a row of the Processes list, his own tap only. The bridge ends that
-- | recorded process and what it started (answers {stopped}).
-- | A line of the list may be several (a test, its simulator, its wait): one after the other. One that ended with the one
-- | before it (404) is no failure while another was stopped.
stopProcesses :: forall m. MonadBridge m => Array String -> m (Either ApiError Json)
stopProcesses ids = foldM one (Left Missing) ids
  where
  one was id = do
    r <- postJson ("../v1/processes/" <> id <> "/stop") (fromObject O.empty)
    pure case was of
      Left e | not (gone e) -> was -- what went wrong first is said
      Right _ | Left e <- r, gone e -> was
      _ -> r
  gone = case _ of
    Missing -> true
    Failed 404 _ -> true
    _ -> false

-- | POST /v1/agents/<id>/wrong {resume: true} (to-do #925): Resume on a paused agent row, the same guarded path as Stop
-- | (his own tap only). The bridge asks the main session to resume it (answers {queued}); any other row is refused (409).
-- | POST /v1/agents/<id>/react {emoji: "❓"} (story #170): ❓ on any Work row; the bridge sends the main session a
-- | REACTION line naming the row and keeps `asked.at` on it. A second one within 15 minutes sends nothing.
-- | GET /v1/agents/<id>/output (story #306): an agent's last few messages and tools, read only when he taps Show output.
agentOutput :: forall m. MonadBridge m => String -> m (Either ApiError Json)
agentOutput id = getJson ("../v1/agents/" <> id <> "/output")

askRow :: forall m. MonadBridge m => String -> m (Either ApiError Json)
askRow id = postJson ("../v1/agents/" <> id <> "/react") (fromObject (O.fromFoldable [ Tuple "emoji" (fromString "❓") ]))

resumeAgent :: forall m. MonadBridge m => String -> m (Either ApiError Json)
resumeAgent id = postJson ("../v1/agents/" <> id <> "/wrong") (fromObject (O.fromFoldable [ Tuple "resume" (fromBoolean true) ]))

-- | POST /v1/inbox/react {note, emoji} (#2002): his tapback on a note in the board's thread; "" takes it off. Roundhouse's
-- | call; the bridge reads only these two fields and keeps it to the board's own conversation.
reactNote :: forall m. MonadBridge m => Int -> String -> m (Either ApiError Json)
reactNote note emoji = postJson "../v1/inbox/react" (fromObject (O.fromFoldable [ Tuple "note" (fromNumber (toNumber note)), Tuple "emoji" (fromString emoji) ]))

-- | POST /v1/board/star {kind, id, on} (story #212): his star on a message of the board's thread, "msg" (his) or "note"
-- | (Claude's); on false takes it off. Kept on the bridge, so every board and app shows it.
starMessage :: forall m. MonadBridge m => String -> Int -> Boolean -> m (Either ApiError Json)
starMessage kind id on = postJson "../v1/board/star" (fromObject (O.fromFoldable [ Tuple "kind" (fromString kind), Tuple "id" (fromNumber (toNumber id)), Tuple "on" (fromBoolean on) ]))

-- | Compact (to-do #516): POST /v1/session/compact types /compact into the main Claude's tmux pane when it is idle, with
-- | {instructions}, his note on what to keep, when there is one (to-do #2064). A 400 or 409 says why not.
compactSession :: forall m. MonadBridge m => String -> m (Either ApiError Json)
compactSession note = postJson "../v1/session/compact" (fromObject (if trim note == "" then O.empty else O.singleton "instructions" (fromString note)))

-- | Clear and Restart (story #357): POST /v1/session/clear or /v1/session/restart {}, after the board's confirm. A 409 says why not.
resetSession :: forall m. MonadBridge m => String -> m (Either ApiError Json)
resetSession kind = if kind == "restart" then postJson "../v1/session/restart" (fromObject O.empty) else postJson "../v1/session/clear" (fromObject O.empty)

-- | Phone approvals (Bridge.Types.Phone): POST /v1/phone/pair {} answers a pairing QR code; POST /v1/phone/forget {id}
-- | unpairs that device ({} for an older bridge's one device; to-do #341). The Mac's keyed board only (the bridge
-- | refuses everyone else).
phonePair :: forall m. MonadBridge m => m (Either ApiError Json)
phonePair = postJson "../v1/phone/pair" (fromObject O.empty)

phoneForget :: forall m. MonadBridge m => String -> m (Either ApiError Json)
phoneForget id = postJson "../v1/phone/forget" (fromObject (if id == "" then O.empty else O.singleton "id" (fromString id)))

-- | Bridge settings (Bridge.Types.BridgeSettings, to-do #290): POST /v1/bridge/settings {key: value} saves (null takes a
-- | key out of the file); POST /v1/bridge/restart {} restarts it. The Mac's keyed board only.
bridgeSettingsSave :: forall m. MonadBridge m => String -> Json -> m (Either ApiError Json)
bridgeSettingsSave key v = postJson "../v1/bridge/settings" (fromObject (O.fromFoldable [ Tuple key v ]))

bridgeRestart :: forall m. MonadBridge m => m (Either ApiError Json)
bridgeRestart = postJson "../v1/bridge/restart" (fromObject O.empty)

-- | Settings > Watchers (to-do #483): one change to a watcher ({key: value}), or Run now. The Mac's keyed board only.
watcherPost :: forall m. MonadBridge m => String -> Boolean -> Json -> m (Either ApiError Json)
watcherPost id run body = postJson ("../v1/watchers/" <> id <> (if run then "/run" else "")) body

-- | Story #432: add a watcher of your own {name, command, everySec, timeoutSec}. The Mac's keyed board only (its edit,
-- | delete and on/off go through watcherPost with its own- id; the app's board may send only {on}).
ownWatcherAdd :: forall m. MonadBridge m => Json -> m (Either ApiError Json)
ownWatcherAdd = postJson "../v1/watchers/own"

-- | Settings > General > Code host (story #175): POST /v1/code-host {host}. The Mac's keyed board only.
codeHostPost :: forall m. MonadBridge m => String -> m (Either ApiError Json)
codeHostPost host = postJson "../v1/code-host" (fromObject (O.fromFoldable [ Tuple "host" (fromString host) ]))

-- | Settings > General > Code host > GitLab host (to-do #1069): POST /v1/code-host {gitlabHost} saves it ("" = glab's
-- | own default) and checks the sign-in there at once. The Mac's keyed board only.
gitlabHostPost :: forall m. MonadBridge m => String -> m (Either ApiError Json)
gitlabHostPost h = postJson "../v1/code-host" (fromObject (O.fromFoldable [ Tuple "gitlabHost" (fromString h) ]))

-- | Settings > Add-ons (docs/add-ons.md): one change to an add-on ({key: value}; action ""), or one of its jobs
-- | (install | update | check | uninstall | cancel). The Mac's keyed board only.
-- | POST /v1/tokens/switches {key: value} (story #194): one token switch, from the Mac's keyed board
tokenSwitchPost :: forall m. MonadBridge m => String -> Json -> m (Either ApiError Json)
tokenSwitchPost key v = postJson "../v1/tokens/switches" (fromObject (O.singleton key v))

-- | POST /v1/changes/autofix {repo, on} (story #327): one repo's auto-fix switch, from the Mac's keyed board; answers what
-- | GET /v1/changes answers
autofixPost :: forall m. MonadBridge m => String -> Boolean -> m (Either ApiError Json)
autofixPost repo on = postJson "../v1/changes/autofix" (fromObject (O.fromFoldable [ Tuple "repo" (fromString repo), Tuple "on" (fromBoolean on) ]))

-- | POST /v1/tokens/pace {on} or a reading {used, reset} (story #191): plan pacing, from the Mac's keyed board
pacePost :: forall m. MonadBridge m => Json -> m (Either ApiError Json)
pacePost = postJson "../v1/tokens/pace"

-- | POST /v1/pacing {key: n} (to-do #1952): one pacing rule (onPace, ahead, pauseAt), from the usage popover on the Mac's
-- | keyed board or a paired device's (to-do #2489); answers the rules and what they allow now (Bridge.Types.PlanUsage decodePacing)
pacingPost :: forall m. MonadBridge m => String -> Int -> m (Either ApiError Json)
pacingPost key n = postJson "../v1/pacing" (fromObject (O.singleton key (fromNumber (toNumber n))))

-- | POST /v1/pacing with a whole body (story #505): {mode: "auto" | "manual"} or {pin: {count, until}}
pacingPostBody :: forall m. MonadBridge m => Json -> m (Either ApiError Json)
pacingPostBody = postJson "../v1/pacing"

addonPost :: forall m. MonadBridge m => String -> String -> Json -> m (Either ApiError Json)
addonPost id action body = postJson ("../v1/addons/" <> id <> (if action == "" then "" else "/" <> action)) body

-- | Story #625: one change to where his messages come from (POST /v1/board/origins {device, name} or {app, only}); every
-- | board on the bridge reads it back on GET /v1/watchers (host.origins).
originsPost :: forall m. MonadBridge m => Json -> m (Either ApiError Json)
originsPost = postJson "../v1/board/origins"

-- | To-do #1007: the tabs he hides on this bridge, the whole list (POST /v1/board/tabs {hidden: [slug, ...]}); every
-- | board on the bridge reads it back on GET /v1/watchers (host.hiddenTabs).
-- | Story #399: move a story in the order (his drag on the Plan's Up next): {ref, top: true} or {ref, before | after: ref}.
storyOrderPost :: forall m. MonadBridge m => String -> String -> Maybe String -> m (Either ApiError Json)
storyOrderPost ref how anchor = postJson "../v1/stories/order" (fromObject (O.fromFoldable [ Tuple "ref" (fromString ref), Tuple how (maybe (fromBoolean true) fromString anchor) ]))

-- | To-do #2496: his drag of a to-do on the Plan's Up next or Later: the section's to-dos in the new order, the row moved
-- | and, when the move crossed a priority, the priority it takes (POST /v1/todos/order {ids, id, priority?}).
todoOrderPost :: forall m. MonadBridge m => Array Int -> Int -> Maybe String -> m (Either ApiError Json)
todoOrderPost ids id prio = postJson "../v1/todos/order" (fromObject (O.fromFoldable ([ Tuple "ids" (fromArray (map (fromNumber <<< toNumber) ids)), Tuple "id" (fromNumber (toNumber id)) ] <> maybe [] (\p -> [ Tuple "priority" (fromString p) ]) prio)))

tabsPost :: forall m. MonadBridge m => Array String -> m (Either ApiError Json)
tabsPost hidden = postJson "../v1/board/tabs" (fromObject (O.fromFoldable [ Tuple "hidden" (fromArray (map fromString hidden)) ]))

-- | To-do #1039: Dismiss on a Just finished row (POST /v1/board/dismissed {id}); every board on the bridge reads the list
-- | back on GET /v1/watchers (host.dismissedFinished).
dismissFinishedPost :: forall m. MonadBridge m => String -> m (Either ApiError Json)
dismissFinishedPost id = postJson "../v1/board/dismissed" (fromObject (O.singleton "id" (fromString id)))

-- | To-do #2424: the chat seen up to a note's time (POST /v1/board/seen {t}); the bridge counts the app icon's unread
-- | badge from it.
chatSeenPost :: forall m. MonadBridge m => Number -> m (Either ApiError Json)
chatSeenPost t = postJson "../v1/board/seen" (fromObject (O.singleton "t" (fromNumber t)))
