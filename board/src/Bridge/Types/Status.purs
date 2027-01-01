-- | GET /v1/status: what Claude is doing now and whether it is listening; the open question cards (the board answers
-- | them in the chat pane) and the permission / plan cards (drawn as "waiting in the app"; on a bridge started with
-- | --mac-confirm, `macConfirm`, with Allow / Deny: the bridge then asks him in its own Mac dialog before any Allow counts).
module Bridge.Types.Status
  ( Status
  , AiText
  , aiTextOf
  , QuestionCard
  , CardQuestion
  , Hold
  , Compact
  , decodeCompact
  , SessionCtl
  , decodeSessionCtl
  , decodeStatus
  , decodeCard
  , decodeHold
  , PhoneLimit
  , approvalsOffText
  ) where

import Prelude

import Data.Argonaut.Core (Json, toBoolean)
import Data.Array (length, mapMaybe, null)
import Data.Maybe (Maybe(..), fromMaybe)
import Bridge.Types.Notice (Notice, decodeNotices)
import Bridge.Types.Phone (Phone, decodePhone)
import Bridge.Types.PlanUsage (PlanUsage, decodePlanUsage)
import Utils.Json (Obj, arr, boolOr, field, intOr, num, obj, str, strOr)

type CardQuestion = { question :: String, header :: String, multi :: Boolean, options :: Array { label :: String, description :: String } }

type QuestionCard = { id :: String, app :: String, questions :: Array CardQuestion, waitUntil :: Maybe Number }

-- | A permission or plan card: shown; decided here only when the status says `macConfirm`.
-- | A permission / blocked card. `worker`: a background worker's card names it by its row's plain label (else "").
-- | `retry`: a worker's refusal card (auto mode refused its call; Retry lets it try once more). `reason`: the refusal's.
-- | head, allow, deny: the card's head and button words as the bridge decided them (bridge/cardtext.mjs cardHead,
-- | cardButtons; convention audit B1); Nothing from an older bridge, which keeps the board's own words.
-- | phone: what a paired phone can do with it (to-do #4150); Nothing: not sent to one, or an older bridge.
type Hold = { id :: String, kind :: String, tool :: String, summary :: String, worker :: String, reason :: String, retry :: Boolean, what :: String, head :: Maybe String, allow :: Maybe String, deny :: Maybe String, phone :: Maybe PhoneLimit }

-- | cut: the phone did not get the whole text, so it can only deny it; until: the end of its time to answer, epoch ms.
type PhoneLimit = { cut :: Boolean, until :: Number }

-- | The words for the AI state (views/words.mjs aiText, by FFI; thin bridge M5): the label beside the dot ("" when
-- | listening), its tooltip, the line over the chat (Nothing when listening). Made by the board from `aiState`; the
-- | served `aiText` is the same file's, left for the legacy Swift panels. A state it does not know: the unknown words.
type AiText = { label :: String, tip :: String, warning :: Maybe String }

foreign import aiWords :: String -> { label :: String, tip :: String, warning :: String }

aiTextOf :: String -> AiText
aiTextOf st = let w = aiWords st in { label: w.label, tip: w.tip, warning: if w.warning == "" then Nothing else Just w.warning }

-- | Compact (to-do #516, bridge/compact.mjs): sent to both boards (the Mac's and the apps', #1492), only while the main Claude runs inside
-- | tmux (no field: no button). ready: it is idle, so Compact types /compact now; why: the first reason it is not. noteMax:
-- | the longest note on what to keep this bridge takes (to-do #2064); 0 from an older bridge, which takes none.
type Compact = { ready :: Boolean, why :: String, noteMax :: Int }

decodeCompact :: Json -> Maybe Compact
decodeCompact j = do
  o <- obj j
  pure { ready: boolOr false o "ready", why: strOr "" o "why", noteMax: intOr 0 o "noteMax" }

-- | Clear and Restart (story #357, bridge/server.mjs sessionStatus): sent with compact, so only inside tmux. clear: Compact's
-- | idle rules; restart: ready unless the pane was not started by a Roundhouse launcher (why), plus what stops with it
-- | (midTurn, workers, cards) for the confirm; after: the last Clear or Restart for 5 minutes, state waiting, waking,
-- | back or lost (why: look at the terminal).
type SessionCtl =
  { clear :: Compact
  , restart :: { ready :: Boolean, why :: String, midTurn :: Boolean, workers :: Int, cards :: Int }
  , after :: Maybe { kind :: String, state :: String, why :: String, at :: Number }
  }

decodeSessionCtl :: Json -> Maybe SessionCtl
decodeSessionCtl j = do
  o <- obj j
  clear <- field o "clear" >>= decodeCompact
  r <- field o "restart" >>= obj
  pure
    { clear
    , restart: { ready: boolOr false r "ready", why: strOr "" r "why", midTurn: boolOr false r "midTurn", workers: intOr 0 r "workers", cards: intOr 0 r "cards" }
    , after: field o "after" >>= obj <#> \a -> { kind: strOr "" a "kind", state: strOr "" a "state", why: strOr "" a "why", at: fromMaybe 0.0 (num a "at") }
    }

type Status =
  { now :: Maybe String
  , nowAt :: Maybe Number
  , aiState :: String
  , aiLive :: Boolean
  , waiting :: Int
  , cards :: Array QuestionCard
  , holds :: Array Hold
  , macConfirm :: Boolean
  -- | `approvals` "on" | "off": whether this bridge can take a decision at all. `approvalsOffRefusal`: it is off and a worker's
  -- | refusal is showing with no card because of it (the board's red banner).
  , approvals :: String
  , approvalsOffRefusal :: Boolean
  -- | Phone approvals through a relay (Bridge.Types.Phone): Nothing unless the bridge's setting is on (and this is the Mac's keyed board).
  , phone :: Maybe Phone
  -- | The bridge's "Claude isn't listening" words (to-do #277: `watcher.notice`, set only while an AI is registered, ear.off
  -- | is absent and no watcher has been alive for 60 s). Nothing otherwise, and from an older bridge.
  , listenNotice :: Maybe String
  -- | The bridge's notices (to-do #309, bridge/served.mjs noticesOf): the header's line. [] from an older bridge.
  , notices :: Array Notice
  -- | To-do #3653: do this device's taps count as his? Served to the app's board only; Nothing from an older bridge.
  , approved :: Maybe Boolean
  , compact :: Maybe Compact
  -- | Story #364: how much of the Claude plan is used (Bridge.Types.PlanUsage); Nothing with no reading or an older bridge.
  , plan :: Maybe PlanUsage
  , session :: Maybe SessionCtl
  }

decodeQuestion :: Json -> Maybe CardQuestion
decodeQuestion j = do
  o <- obj j
  question <- str o "question"
  let options = mapMaybe option (arr o "options")
  if null options then Nothing else pure { question, header: strOr "" o "header", multi: boolOr false o "multiSelect", options }
  where
  option x = do
    p <- obj x
    label <- str p "label"
    if label == "" then Nothing else pure { label, description: strOr "" p "description" }

-- | Only a card whose kind is `question` (and whose every question can be drawn) is answerable from the board.
decodeCard :: Json -> Maybe QuestionCard
decodeCard j = do
  o <- obj j
  id <- str o "id"
  if str o "kind" /= Just "question" then Nothing else pure unit
  let qs = arr o "questions"
  let questions = mapMaybe decodeQuestion qs
  if null questions || length questions /= length qs then Nothing
  else pure { id, app: strOr "" o "app", questions, waitUntil: num o "waitUntil" }

decodeHold :: Json -> Maybe Hold
decodeHold j = do
  o <- obj j
  id <- str o "id"
  what <- str o "what" -- required: the bridge stores the plain words on every ask; a card without them is not drawn
  let
    nonEmpty k = case str o k of
      Just "" -> Nothing
      v -> v
  pure { id, kind: strOr "permission" o "kind", tool: strOr "" o "tool", summary: strOr "" o "summary", worker: strOr "" o "worker", reason: strOr "" o "reason", retry: boolOr false o "retry", what, head: nonEmpty "head", allow: nonEmpty "allow", deny: nonEmpty "deny", phone: field o "phone" >>= obj >>= \p -> num p "until" <#> { cut: boolOr false p "cut", until: _ } }

-- | An older bridge sends no `notices`: the two it had words for, from its own fields.
legacyNotices :: Obj -> Array Notice
legacyNotices o =
  (if strOr "on" o "approvals" == "off" && boolOr false o "approvalsOffRefusal" then [ { id: "approvals-off", level: "error", text: approvalsOffText, since: 0.0, action: Nothing } ] else [])
    <> case field o "watcher" >>= obj of
      Just w | boolOr false w "notListening", Just t <- str w "notice" -> [ { id: "not-listening", level: "warning", text: t, since: 0.0, action: Nothing } ]
      _ -> []

-- | views/words.mjs APPROVALS_OFF_TEXT (the bridge's approvals-off notice), for an older bridge that sends no notices.
foreign import approvalsOffText :: String

decodeStatus :: Json -> Maybe Status
decodeStatus j = do
  o <- obj j
  let n = field o "now" >>= obj
  pure
    { now: n >>= \x -> str x "text"
    , nowAt: n >>= \x -> num x "t"
    , aiState: strOr (if boolOr false o "aiLive" then "live" else "offline") o "aiState"
    , aiLive: boolOr false o "aiLive"
    , waiting: length (arr o "asks") + length (arr o "cards")
    , cards: mapMaybe decodeCard (arr o "cards")
    , holds: mapMaybe decodeHold (arr o "asks")
    , macConfirm: boolOr false o "macConfirm"
    , approvals: strOr "on" o "approvals"
    , approvalsOffRefusal: boolOr false o "approvalsOffRefusal"
    , phone: field o "phone" >>= decodePhone
    , listenNotice: do
        w <- field o "watcher" >>= obj
        if boolOr false w "notListening" then str w "notice" else Nothing
    , approved: field o "approved" >>= toBoolean
    , notices: case field o "notices" of
        Just _ -> decodeNotices o
        Nothing -> legacyNotices o
    , compact: field o "compact" >>= decodeCompact
    , plan: field o "plan" >>= decodePlanUsage
    , session: field o "session" >>= decodeSessionCtl
    }
