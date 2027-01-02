-- | The chat pane (written fresh; the plan's D4 "Chat"): the conversation from /v1/board/thread, his messages right in
-- | accent with their ticks and the AI's tapback, the AI's notes left, a time line where ten minutes passed, routine
-- | acks drawn as ticks (not bubbles), "Show older" at the top, a "new" pill when he has scrolled up; the composer
-- | grows with its lines, Return sends, Shift-Return makes a line, a failed send keeps the text with "Not sent: Retry".
-- | Batch 2: the AI's notes in safe Markdown (Component.Markdown) with their pictures; question cards above the composer
-- | (Roundhouse's QuestionCardView: one tap answers one single-choice question, else pick and Send, "Other…" types one);
-- | permission and plan cards only as "waiting in the app", never a button — unless the bridge runs --mac-confirm
-- | (`decide`): then Deny and Allow…, and an Allow is final only after he clicks Allow in the Mac's own dialog.
-- | #2002: his tapbacks on a note, as in Roundhouse: the ⋯ under a note (shown on hover with a mouse, always on a touch
-- | screen) or a long press opens the bar (❤️ 👍 👎 ‼️ ❓); a tap sets one, the same one again takes it off.
module Component.ChatPanel
  ( render
  , otherId
  , holdHead
  , holdAllow
  , holdDeny
  , holdLine
  , holdWhat
  , holdCmd
  , holdWhy
  , CardText
  , cardTextOf
  ) where

import Prelude

import Bridge.Types.Status (Hold, QuestionCard)
import Bridge.Types.Image (Image)
import Component.ChatPictures as Pictures
import Component.CardsHelpers (Pick, answersOnTap, complete, emptyPick)
import Component.Markdown as Markdown
import Component.Notices (askApproval)
import Component.OwnWords (ownWords)
import Component.Origins as Origins
import Component.StayReply as StayReply
import Component.Refs (RefCtx, msgRefs, target)
import Data.Map (Map)
import Data.Map as M
import Data.Set as Set
import Bridge.Types.Thread (Star, ThreadRow)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.HandsFree as HF
import Component.HoldHelpers (Here(..), holdHere, whyNot)
import Bridge.NativeHelpers (CardsEvent)
import Component.Outbox (pictureFailed)
import Component.Notices (sign)
import Component.Unread as Unread
import Component.Speak as Speak
import Component.VoiceReply (replyIcon, voiceBtn)
import Component.ShotHelpers (FileRef, Shot, fileType, outgoingShots, room, shotBadge, shotTrouble, sizeText, trayLabel, trayPictures, trayTroubles)
import Data.Int (floor) as I
import Component.NoteQuestions (NoteQ, QLook(..), withoutQuestionLines)
import Web.Event.Event (EventType(..))
import Utils.DataFold (quoteText)
import Utils.Details (foldNote)
import Utils.Links as Links
import Utils.Memo (keep, keepOn)
import Utils.Refs as R
import Data.Tuple (Tuple(..))
import Component.ChatHelpers (DictIn(..), Reply, sameReply, Item(..), LocalTrace, agentWords, isAwayNote, itemsWith, maxChars, quoteShown, reactionName, reactions, replyOf, starLine, tickLook, typing)

import Component.View (button, domId, pictures, testId)
import Component.ImagesHelpers (sizedImage)
import Data.Array (elem, filter, index, mapWithIndex, null)
import Data.Array as Data.Array
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (joinWith, trim)
import Data.String.CodeUnits (length) -- UTF-16 units, as the bridge counts (to-do #195)
import Data.String as Str
import Halogen as H
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Elements.Keyed as HK
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

type Props =
  { from :: Maybe { only :: Array String, filter :: Origins.Filter, choices :: { apps :: Array Origins.Choice, devices :: Array Origins.Choice }, open :: Boolean, news :: Int } -- story #625: the filter's menu or its line; Nothing: neither
  , mayType :: Boolean -- the newest message is among those shown
  , refs :: RefCtx
  , rows :: Array ThreadRow
  , more :: Boolean
  , now :: Number
  , tz :: Number
  , draft :: String
  -- | his pictures for the next message, the tray's note, files dragged over the pane (docs/plans/2026-12-11-board-send-pictures.md)
  , shots :: Array Shot
  , shotNote :: Maybe String
  , dropping :: Boolean
  , sending :: Boolean -- P3-R1: the app waits for dictated words before the box goes (Send then sends at once)
  , sendError :: Maybe String
  -- | #1999 (Component.Outbox): what Send queued and has not landed, each with the words of what it waits for; the line
  -- | over the box while Send waits for a picture to upload
  , pending :: Array { key :: Int, words :: String, pics :: Int, shots :: Array Image, shotFrom :: Maybe String, chip :: Maybe String, line :: String }
  , sendNote :: Maybe String
  , voiceNote :: Maybe String -- to-do #3096: why a tap on a Reply's microphone changed nothing
  , voiceTo :: Maybe Reply -- the message the app listens for a reply to
  , waitingUp :: Boolean
  -- | #1999 (Component.NoteQuestions): each note's questions (--ask), drawn as a card in the note
  , noteQs :: Map Int (Array NoteQ)
  -- | #527: draw the box that shows formatting as he types; offer to make the paste in it a code block
  , rich :: Boolean
  , boxOffer :: Boolean
  , replyLine :: Maybe StayReply.Line -- to-do #4293: what became of the reply he sent while reading further up
  , newPill :: Maybe Unread.Pill -- to-dos #2726, #3816: to the first unread message, then to the end
  , unreadLines :: Array Unread.Line -- to-do #2726: the "New" line over the first unread message
  , backPill :: Boolean -- story #326: an old note a search opened is on screen: a pill back to the newest
  , loaded :: Boolean
  , cards :: Array QuestionCard
  -- | #2005: the question cards he opened whole (on a phone a card is folded until he does)
  , cardsOpen :: Array String
  -- | #2005: "Answered: …" lines for cards answered here whose bridge note has not come yet
  , traces :: Array LocalTrace
  , holds :: Array Hold
  , decide :: Boolean
  -- | Step 4 (docs/plans/2026-12-11-native-shell.md): the app's bundled board. `app`: a card's Allow / Deny is the app's
  -- | own sheet; `speak`: the app's dictation is offered (Speak / Stop), `listening` / `refining` its state, `dictNote` its line
  , app :: Boolean
  , cardsAt :: CardsEvent -- to-do #3071: where the app answers a card on this device
  , speak :: Boolean
  -- | the app's attach menu (Screenshot of this screen, Photo Library, Take Photo, Choose Files) instead of the file picker
  , attachMenu :: Boolean
  , listening :: Boolean
  , starting :: Boolean -- to-do #2728: Speak tapped, and the app keeps no sound yet: "Wait…"
  , refining :: Boolean
  , dictNote :: String
  , picks :: Map String Pick
  , answering :: Array String
  , cardError :: Maybe { id :: String, text :: String }
  , images :: Map String String
  -- | Reply on a to-do (#1999) or a bubble (#2013): "Re: to-do #3 Sign in", shown over the box with a ✕.
  , about :: Maybe String
  -- | Story #361: the reply is on an open question: Just answers (the box under the chip; true: it answers, false: a comment)
  , aboutAnswers :: Maybe { on :: Boolean, question :: String }
  -- | #2002: the note whose tapback bar is open, and the notes whose tapback is on its way
  , reactOpen :: Maybe Int
  , reacting :: Array Int
  -- | to-do #1338: the log follows its end (Utils.Dom.watchChatEnd keeps it there when a size changes)
  , follow :: Boolean
  -- | story #212: the Starred list is shown instead of the conversation; the list; whether it came; stars on their way
  , starredOpen :: Boolean
  , pics :: Pictures.State -- story #592: the chat's pictures, shown instead of the conversation
  , sizes :: M.Map String { w :: Int, h :: Int } -- to-do #2271: his pictures' sizes, known before they load
  , stars :: Array Star
  , starsLoaded :: Boolean
  , starring :: Array String
  -- | Story #323: hands-free, when the app offers it: on or off, its state line, and whether it may come on now
  -- | (Nothing: no button, no words, no room)
  , handsFree :: Maybe HandsFreeRow
  }

type HandsFreeRow = { on :: Boolean, line :: Maybe HF.Line, hint :: String, known :: Boolean, canStart :: Boolean, why :: String }

-- | Story #323, to-do #3256: hands-free is one round button beside Speak, with no row of its own (the row took 52 px of
-- | the chat). Off: a sound wave in a circle. On: filled, with a stop square in it. Why it cannot come on yet is its title
-- | and its spoken name. `data-mic-stop`: while it is on it is the page's Stop (Bridge/Native.js stopSeen).
handsFreeButton :: forall m. Maybe HandsFreeRow -> H.ComponentHTML Action () m
handsFreeButton = case _ of
  Nothing -> HH.text ""
  Just r ->
    HH.button
      [ cls [ "hf-round", clsIf r.on "on", clsIf (not r.on && not r.canStart) "idle" ]
      , HP.type_ HP.ButtonButton
      , HE.onClick \_ -> HandsFreeToggle
      -- drawn as disabled while it cannot come on, but a tap still answers, with why in words in its line (as Send's does)
      , HP.attr (HH.AttrName "aria-disabled") (if r.on || r.canStart then "false" else "true")
      , HP.attr (HH.AttrName "role") "switch"
      , HP.attr (HH.AttrName "aria-checked") (if r.on then "true" else "false")
      , HP.attr (HH.AttrName "aria-label") (if r.on || r.canStart || r.why == "" then "Hands-free" else "Hands-free: " <> r.why)
      , HP.attr (HH.AttrName "data-hf-switch") "1"
      , HP.attr (HH.AttrName "data-mic-stop") (if r.on then "1" else "0")
      , HP.title (if r.on then "Turn hands-free off" else if r.canStart then "Hands-free: talk to Claude and hear the answers, without tapping" else r.why)
      , testId "ai.chat.handsfree"
      ]
      [ handsFreeIcon r.on ]

-- | To-do #3255: the one line that says what hands-free is doing now, in words, with a small bar that only the microphone
-- | moves, and under it how to use it (or, once he knows, how to end it). When it ended by itself the line is the reason: a
-- | button, which stays until he touches it.
handsFreeLine :: forall m. Maybe HandsFreeRow -> H.ComponentHTML Action () m
handsFreeLine row = case row >>= _.line of
  Nothing -> HH.text ""
  Just l | l.off ->
    HH.button [ cls [ "hf-off" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> HandsFreeDismiss, HP.title "Put this line away", testId "ai.chat.handsfree.state" ]
      [ HH.span [ HP.attr (HH.AttrName "role") "status" ] [ HH.text l.text ]
      , SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 16.0, SA.height 16.0, SA.classes [ HH.ClassName "hf-x" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
          [ SE.path [ HP.attr (HH.AttrName "d") "M4 4l8 8M12 4l-8 8", HP.attr (HH.AttrName "fill") "none", HP.attr (HH.AttrName "stroke") "currentColor", HP.attr (HH.AttrName "stroke-width") "1.5", HP.attr (HH.AttrName "stroke-linecap") "round" ] ]
      ]
  Just l ->
    HH.div [ cls [ "hf-say", clsIf (maybe false _.known row) "known" ] ]
      [ HH.div [ cls [ "hf-state" ], testId "ai.chat.handsfree.state" ]
          [ if l.level then HH.span [ cls [ "hf-level" ], HP.attr (HH.AttrName "aria-hidden") "true", testId "ai.chat.handsfree.level" ] [ HH.span_ [] ] else HH.text ""
          , HH.span [ cls [ "hf-now" ], HP.attr (HH.AttrName "role") "status" ] [ HH.text l.text ]
          ]
      , HH.div [ cls [ "hf-how", "small" ], testId "ai.chat.handsfree.how" ] [ HH.text (maybe "" _.hint row) ]
      ]

handsFreeIcon :: forall w i. Boolean -> HH.HTML w i
handsFreeIcon on =
  SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 20.0, SA.height 20.0, SA.classes [ HH.ClassName "hf-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
    [ if on then SE.path [ HP.attr (HH.AttrName "d") "M5 4h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", HP.attr (HH.AttrName "fill") "currentColor" ]
      else SE.path [ HP.attr (HH.AttrName "d") "M2 6.5v3M5 4v8M8 1.75v12.5M11 4v8M14 6.5v3", HP.attr (HH.AttrName "fill") "none", HP.attr (HH.AttrName "stroke") "currentColor", HP.attr (HH.AttrName "stroke-width") "1.5", HP.attr (HH.AttrName "stroke-linecap") "round" ]
    ]

-- | Over the log, after the chat was opened at one message from somewhere else: one tap back there.
backBar :: forall w. Action -> String -> String -> HH.HTML w Action
backBar act tid words = HH.div [ cls [ "pics-back" ] ]
  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> act, testId tid ] [ HH.text words ]
  , HH.button [ cls [ "chip", "back-gone" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> BackGone, HP.title "Stay in the chat", HP.attr (HH.AttrName "aria-label") "Hide the way back and stay in the chat", testId "ai.chat.back.gone" ] [ HH.text "✕" ]
  ]

render :: forall m. Props -> H.ComponentHTML Action () m
render p | p.starredOpen = starredView p
render p | p.pics.open = Pictures.view { pics: p.pics, now: p.now, tz: p.tz }
render p =
  let
    hfOn = maybe false _.on p.handsFree
  in
  HH.div
    [ cls [ "chat", clsIf p.dropping "dropping", clsIf hfOn "hf-on" ]   -- story #323 UI review 2: the cards number their options
    , testId "ai.chat.pane"
    , HE.handler (EventType "dragover") ChatDragOver
    , HE.handler (EventType "dragleave") ChatDragLeave
    , HE.handler (EventType "drop") ChatDrop
    ]
    [ case p.pics.back of
        Pictures.NoBack -> HH.text ""
        Pictures.BackToPictures -> backBar PicsOpen "ai.chat.pictures.back" "‹ Back to pictures" -- story #592
        Pictures.BackToTodo n -> backBar (BackToTodo n) "ai.chat.todo.back" ("‹ Back to to-do #" <> show n) -- to-do #3877
        Pictures.BackToPlace _ _ -> backBar PlaceBack "ai.chat.place.back" "‹ Back to where you were" -- to-do #4293
    , case p.from of
        Just f -> HH.div [ cls [ "from-over" ] ] ((if f.open then [ Origins.menu f.only f.filter f.choices ] else []) <> (if Origins.anyOn f.filter then [ Origins.bar f.filter f.choices f.news ] else [])) -- the menu first (board.css puts it under the line): it is not redrawn, nor its focus lost, when the line comes
        Nothing -> HH.text ""
    -- to-do #3816: the way back up is at the log's top (at its foot it lay over the newest message's Reply, for as long as he stayed)
    , case p.newPill of
        Just w@(Unread.ToFirst Unread.Above _) -> pillRow "new-pill up" "ai.chat.new" ToFirstNew (Unread.pillFace w)
        _ -> HH.text ""
    , HH.div [ cls [ "chatlog" ], HP.ref (H.RefLabel "chatlog"), HE.onScroll \_ -> ChatScrolled, testId "ai.chat.log", HP.attr (HH.AttrName "data-follow") (if p.follow then "1" else "0") ]
        -- to-do #1290: the cards are the log's last item, not a strip of their own over the box. On a phone that strip
        -- left the log 190 px, and a drag that began on a card moved nothing; in the log it scrolls with it. The notes
        -- have a box of their own so the cards stay the log's second child: a note landing never redraws a card (its
        -- "Other" field kept its focus and what he typed).
        -- to-do #1338: keyed, each note drawn lazily (`cells`): the 1 s tick draws again only a note that changed
        [ HK.div [ cls [ "chatlog-notes" ] ]
            ( (if p.more then [ Tuple "more" (button [ "more" ] "ai.chat.older" OlderThread "Show older") ] else [])
                <> (if null p.rows then [ Tuple "empty" (HH.p [ cls [ "empty" ] ] [ HH.text (if not p.loaded then "Loading…" else if maybe false (Origins.anyOn <<< _.filter) p.from then maybe "" (\f -> "No messages from " <> Origins.said f.filter f.choices <> ".") p.from <> (if p.more then " Show older looks further back." else "") else "No messages yet.") ]) ] else Unread.withLines Unread.lineView p.unreadLines (cells p))
                <> map (\o -> Tuple ("pending:" <> show o.key) (pendingBubble o)) p.pending
                <> (if p.mayType && typing p.now p.rows then [ Tuple "typing" typingBubble ] else [])
            )
        , if null p.cards && null p.holds then HH.text "" else HH.div [ cls [ "cards" ], testId "ai.chat.cards" ] (map hold p.holds <> map card p.cards)
        ]
    -- to-do #1290: a row of its own under the log (it used to float 110 px up, over a card or the last note)
    -- to-do #2291: the pill floats over the log's foot, small as iMessage's (its row took 40 px from the log, which moved
    -- what he was reading); the button is 44 px tall for a finger, its face smaller
    , case p.newPill of
        Just (Unread.ToFirst Unread.Above _) -> HH.text ""
        Just w@(Unread.ToFirst _ _) -> pillRow "new-pill" "ai.chat.new" ToFirstNew (Unread.pillFace w)
        Just Unread.Finding -> pillRow "new-pill" "ai.chat.new" ToFirstNew (Unread.pillFace Unread.Finding)
        Just Unread.ToEnd -> pillRow "new-pill" "ai.chat.end" ToBottom (Unread.pillFace Unread.ToEnd)
        Nothing -> if p.backPill then pillRow "back-pill" "ai.chat.back" ToBottom (Unread.pillFace Unread.ToEnd) else HH.text ""
    , HH.div [ cls [ "composer" ] ]
        [ handsFreeLine p.handsFree
        -- to-do #4293: always drawn, so that a screen reader hears its words change; the countdown of a retry is not in them
        , HH.div [ cls [ "sr-only" ], HP.attr (HH.AttrName "role") "status", testId "ai.chat.replySent.said" ] [ HH.text (StayReply.heard p.replyLine) ]
        , case p.replyLine of
            Just l -> HH.button [ cls [ "reply-sent", clsIf l.waits "waits" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyShow, HE.onFocus \_ -> ReplyHold true, HE.onBlur \_ -> ReplyHold false, testId "ai.chat.replySent" ]
              [ if l.waits then sign "warning" else HH.text "", HH.span [ cls [ "reply-sent-words" ] ] [ HH.text l.words ], HH.text " ", HH.span [ cls [ "reply-sent-show" ] ] [ HH.text "Show reply" ] ]
            Nothing -> HH.text ""
        -- to-do #2291: a send held by a picture that failed is said on that picture's own line under the tray, with
        -- its 44 px Try again (the line over the box said "Press Try again" far from any button, or with none)
        , case p.sendError of
            Just e | e == pictureFailed && hasFailedPic -> HH.text ""
            Just e -> HH.div [ cls [ "send-error" ], testId "ai.chat.notSent", HP.attr (HH.AttrName "role") "status" ] [ HH.text ("Not sent: " <> e <> " "), if e == pictureFailed then HH.text "" else button [ "retry" ] "ai.chat.retry" Send "Retry" ]
            Nothing -> HH.text ""
        , case p.voiceNote of
            Just n -> HH.div [ cls [ "send-note", "voice-note" ], testId "ai.chat.voiceNote", HP.attr (HH.AttrName "role") "status" ] [ sign "warning", HH.span_ [ HH.text n ] ]
            Nothing -> HH.text ""
        , case p.sendNote of
            Just n -> HH.div [ cls [ "send-note", "dim", "small" ], testId "ai.chat.sendNote", HP.attr (HH.AttrName "role") "status" ] [ HH.text n ]
            Nothing -> HH.text ""
        , case p.about of
            Just a -> HH.div [ cls [ "about" ], testId "ai.chat.about" ] [ HH.span [ cls [ "about-text" ] ] [ HH.text a ], HH.text " ", HH.button [ cls [ "about-clear" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ClearAsk, HP.title "Cancel the reply", HP.attr (HH.AttrName "aria-label") "Cancel the reply", testId "ai.chat.about.clear" ] [ HH.text "✕" ] ]
            Nothing -> HH.text ""
        , case p.about, p.aboutAnswers of -- story #361: a reply on an open question answers it unless he unticks the box
            Just _, Just { on, question } ->
              HH.div [ cls [ "about-answers" ], testId "ai.chat.about.answers" ]
                [ HH.label []
                    [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HE.onChecked ReplyAnswers, testId "ai.chat.about.answers.box" ]
                    , HH.text (" This answers \"" <> question <> "\"")
                    ]
                , HH.span [ cls [ "about-answers-hint" ], testId "ai.chat.about.answers.hint" ]
                    [ HH.text (if on then "Sending closes it in Questions and To-do." else "Sent as a comment: the question stays open.") ]
                ]
            _, _ -> HH.text ""
        , case p.shotNote of
            Just t -> HH.div [ cls [ "shot-note" ], testId "ai.chat.shots.note" ] (map noteLine (Str.split (Str.Pattern "\n") t)) -- story #277 UI review: one line per outcome
            Nothing -> HH.text ""
        , if null p.shots then HH.text "" else HH.div [ cls [ "shot-tray" ], testId "ai.chat.shots" ] (map shot p.shots)
        , if null troubles then HH.text "" else HH.div [ cls [ "shot-troubles" ], testId "ai.chat.shots.troubles" ] (map troubleLine troubles)
        , if p.rich && p.boxOffer then
            HH.div [ cls [ "box-offer" ], testId "ai.chat.codeOffer" ]
              [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.handler (EventType "mousedown") KeepBoxFocus, HE.onClick \_ -> BoxMakeCode, testId "ai.chat.codeOffer.make" ] [ HH.text "Make it a code block" ]
              , HH.button [ cls [ "about-clear" ], HP.type_ HP.ButtonButton, HE.handler (EventType "mousedown") KeepBoxFocus, HE.onClick \_ -> BoxOfferClose, HP.title "Leave the paste as it is", HP.attr (HH.AttrName "aria-label") "Leave the paste as it is", testId "ai.chat.codeOffer.close" ] [ HH.text "✕" ]
              ]
          else HH.text ""
        , HH.div [ cls [ "compose-row" ] ]
            [ if p.attachMenu then
                HH.button
                  [ cls [ "attach" ]
                  , HP.type_ HP.ButtonButton
                  , HE.onClick \_ -> AppAttach
                  , HP.title "Attach a screenshot of this screen, a photo or a file"
                  , HP.attr (HH.AttrName "aria-label") "Attach"
                  , testId "ai.chat.attach"
                  ]
                  [ clipIcon ]
              else HH.label [ cls [ "attach" ], HP.title "Attach pictures or files (or paste a screenshot, or drop files here)", testId "ai.chat.attach" ]
                [ clipIcon
                , HH.input
                    [ HP.type_ HP.InputFile
                    , HP.multiple true
                    , HE.handler (EventType "change") PickShots
                    , HP.attr (HH.AttrName "aria-label") "Attach pictures or files"
                    , testId "ai.chat.attach.input"
                    ]
                ]
            , if p.speak then Speak.button speak else HH.text ""
            , handsFreeButton p.handsFree
            -- #527: the box that shows formatting (Utils.MessageBox) answers to the same properties and events; off (or on
            -- a page that cannot run it), the plain text box below, as it always was
            , if p.rich then HH.element (HH.ElemName "message-box")
                [ HP.id "composer"
                , HP.ref (H.RefLabel "composer")
                , HP.prop (HH.PropName "value") p.draft
                , HP.prop (HH.PropName "readOnly") (p.listening || p.starting)
                , HP.attr (HH.AttrName "data-placeholder") hint
                , HP.attr (HH.AttrName "aria-placeholder") hint
                , HP.title "Return sends; Shift-Return makes a new line"
                , HE.onValueInput DraftInput
                , HE.onKeyDown ComposerKey
                , HE.handler (EventType "paste") ComposerPaste
                , HE.handler (EventType "box-offer") \_ -> BoxOffer
                , HE.handler (EventType "box-broken") \_ -> BoxBroken
                , testId "ai.chat.composer"
                , HP.attr (HH.AttrName "aria-label") "Message"
                ]
                []
              else HH.textarea
                [ HP.id "composer"
                , HP.ref (H.RefLabel "composer")
                , HP.value p.draft
                , HP.readOnly (p.listening || p.starting) -- P3-R3: while the app listens the box is its (one key would lose every later word)
                , HP.rows 1 -- the height is set from the text (Utils.Dom.growComposer)
                , HP.placeholder hint
                , HP.title "Return sends; Shift-Return makes a new line"
                , HE.onValueInput DraftInput
                , HE.onKeyDown ComposerKey
                , HE.handler (EventType "paste") ComposerPaste
                , testId "ai.chat.composer"
                , HP.attr (HH.AttrName "aria-label") "Message"
                ]
            -- #1999 (chat #1947): grey only with nothing to send; a message on its way never holds it (the queue takes it)
            -- #2005: an empty box draws Send as disabled (the style guide's look) but a tap still answers, with why in words
            -- over the box (Board: Empty sets the line), never a dead grey button with only a hover title
            -- to-do #2270 UI review: while it waits for pictures Send says so (the disabled look; a tap still answers)
            , let empty = trim p.draft == "" && null p.shots in HH.button [ cls [ "send", clsIf (empty || p.waitingUp || hasFailedPic) "idle" ], HP.type_ HP.ButtonButton, HE.handler (EventType "mousedown") KeepBoxFocus, HP.attr (HH.AttrName "aria-disabled") (if empty || hasFailedPic then "true" else "false"), HE.onClick \_ -> Send, HP.title (if empty then "Type a message first" else "Send: it goes to the bridge; the ticks show when Claude has it"), testId "ai.chat.send" ]
                [ HH.text (if p.waitingUp then "Waiting…" else "Send") ]
            ]
        , if p.speak then Speak.line speak else HH.text ""
        , let
            n = length (outgoingShots (trim p.draft) p.shots) -- what Send measures: the words and the pictures' and files' lines
          in
            if n > maxChars - 2000 then HH.div [ cls [ "count", clsIf (n > maxChars) "over" ] ] [ HH.text (show n <> " / " <> show maxChars) ] else HH.text ""
        ]
    ]
  where
  pillRow c tid act face =
    HH.div [ cls [ "new-pill-row" ] ]
      [ HH.button [ cls [ c ], HP.type_ HP.ButtonButton, HE.onClick \_ -> act, testId tid ]
          [ HH.span [ cls [ "pill-face" ] ] [ HH.text face.words, if face.arrow == "" then HH.text "" else HH.span [ cls [ "pill-arrow" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (" " <> face.arrow) ] ] ]
      ]
  troubles = trayTroubles p.now p.shots
  speak =
    { place: InBox, name: "ai.chat", on: p.listening && not handsOn {- hands-free listens with the same events -}, starting: p.starting, refining: p.refining, sending: p.sending, handsFree: handsOn
    -- to-do #3072: after a Reply, with nothing written yet, Speak is the next thing to tap
    , next: isJust p.about && not p.listening && not p.starting && trim p.draft == "" && null p.shots
    , words: p.draft, note: p.dictNote
    }
  handsOn = maybe false _.on p.handsFree
  hint = Speak.hint "Message Claude" speak
  tray = trayPictures p.shots
  hasFailedPic = Data.Array.any (\t -> t.key == "failed") troubles
  heldByPic = p.sendError == Just pictureFailed
  -- a picture in the tray: a square preview, its 44 px take-off, and while it is not up a few words and a bar of how
  -- much is sent (to-do #2270: "42%", "Waiting", "Failed"); a file (story #277): its chip instead. Why one is in
  -- trouble is never crammed in its tile: it is a line of its own under the tray (trouble).
  shot sh =
    let
      badge = shotBadge sh
      trouble = isJust (shotTrouble p.now sh)
      what = if isJust sh.file then "file" else "picture"
    in
      HH.div [ cls [ "shot", clsIf (isJust sh.file) "file", clsIf (isJust sh.error) "failed", clsIf (sh.retryAt > 0.0) "waiting", clsIf (isJust sh.from) "from" ], testId ("ai.chat.shot." <> show sh.n) ]
        [ case sh.file of
            Just f -> fileChip f.name (sizeText f.size)
            -- to-do #3253: a tap opens it full screen, the tray's other pictures a swipe away
            Nothing -> HH.button [ cls [ "shot-open" ], HP.id ("shot-open-" <> show sh.n), HP.type_ HP.ButtonButton, HE.onClick \_ -> ViewImage (map _.pic tray) (fromMaybe 0 (Data.Array.findIndex (\t -> t.n == sh.n) tray)), HP.title "Open full screen", HP.attr (HH.AttrName "aria-label") (trayLabel sh <> ": open full screen"), testId ("ai.chat.shot." <> show sh.n <> ".open") ]
              [ HH.img [ HP.src sh.url, HP.alt (trayLabel sh) ] ]
        , HH.button [ cls [ "shot-remove" ], HP.type_ HP.ButtonButton, HP.disabled p.sending, HE.onClick \_ -> RemoveShot sh.n, HP.title ("Take this " <> what <> " off"), HP.attr (HH.AttrName "aria-label") ("Take this " <> what <> " off"), testId ("ai.chat.shot." <> show sh.n <> ".remove") ] [ HH.span [ cls [ "shot-x" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "✕" ] ]
        , if badge == "" then HH.text ""
          else HH.span [ cls [ "shot-state" ], testId ("ai.chat.shot." <> show sh.n <> ".state"), HP.attr (HH.AttrName "role") "status" ]
            [ HH.span [ cls [ "shot-words" ] ] [ HH.text (if isJust sh.file && badge /= "Failed" && badge /= "Waiting" then (if sh.sent < 0.0 then "Uploading" else "Uploading " <> badge) else badge) ]
            , if sh.sent >= 0.0 && not trouble && isNothing sh.error then HH.element (HH.ElemName "progress") [ cls [ "shot-bar" ], HP.attr (HH.AttrName "max") "100", HP.attr (HH.AttrName "value") (show (min 100 (I.floor (sh.sent * 100.0)))), HP.attr (HH.AttrName "aria-label") ("Uploading this " <> what) ] [] else HH.text ""
            ]
        , case sh.from of -- story #512: where a screenshot is from, under its picture
            Just f -> HH.span [ cls [ "shot-from" ], HP.title f.whole, HP.attr (HH.AttrName "aria-hidden") "true", testId ("ai.chat.shot." <> show sh.n <> ".from") ] [ HH.text f.short ]
            Nothing -> HH.text ""
        ]
  -- to-do #2270: a picture or file in trouble, a line of its own under the tray: its thumbnail or name, why in words
  -- he can read, and 44 px buttons: Try now (a try again that waits), Try again (one that failed), Take it off
  troubleLine t =
    HH.div [ cls [ "shot-trouble" ], testId ("ai.chat.shots.trouble." <> t.key), HP.attr (HH.AttrName "role") "status" ]
      [ HH.span [ cls [ "trouble-words" ] ]
          [ HH.span [ cls [ "note-sign" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "⚠ " ]
          , if heldByPic && t.key == "failed" then HH.strong [ testId "ai.chat.notSent" ] [ HH.text "Not sent. " ] else HH.text ""
          , HH.text t.words
          ]
      , HH.span [ cls [ "trouble-acts" ] ]
          [ if null t.retry then HH.text "" else button [ "chip" ] ("ai.chat.shots.trouble." <> t.key <> ".retry") (RetryShots t.retry) t.retryLabel
          , if null t.off then HH.text "" else HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled p.sending, HE.onClick \_ -> RemoveShots t.off, testId ("ai.chat.shots.trouble." <> t.key <> ".takeOff") ] [ HH.text t.offLabel ]
          ]
      ]
  -- the plain words first, in normal text; then the raw command, small and monospace, cut to 3 lines (Show all opens it); then why
  holdBody h = cardView h.id (cardTextOf h)
  -- to-dos #3071, #4150: this device cannot allow this card (not paired, its text cut for the phone, or its time here
  -- over): never a button that cannot work. What was stopped and why, where it can be answered, and Leave it; a cut one
  -- can still be denied, in the app's sheet (signed behind Face ID).
  hold h
    | p.app && holdHere p.cardsAt p.now h /= CanAnswer =
        let
          here = holdHere p.cardsAt p.now h
          hid = "ai.chat.hold." <> h.id
        in
          HH.div [ cls [ "card", "hold", "decide", clsIf (here == TooLong) "part" ], testId hid, HP.id (domId ("ask:" <> h.id)) ]
            [ HH.div [ cls [ "card-head" ] ] [ HH.text (holdHead h) ]
            , holdBody (h { retry = false }) -- never "Let it retry?" where he cannot
            , HH.div [ cls [ "hold-cannot" ], testId (hid <> ".cannot") ] [ HH.text (whyNot p.cardsAt.device here) ]
            , HH.div [ cls [ "card-send" ] ]
                [ if here == TooLong then HH.button [ cls [ "deny" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AppCards, testId (hid <> ".app") ] [ HH.text "Deny in the app" ] else HH.text ""
                , HH.button [ cls [ "deny" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> HoldLeave h.id, testId (hid <> ".leave") ] [ HH.text "Leave it" ]
                ]
            ]
    | p.app =
        HH.div [ cls [ "card", "hold" ], testId ("ai.chat.hold." <> h.id), HP.id (domId ("ask:" <> h.id)) ]
          [ HH.div [ cls [ "card-head" ] ] [ HH.text (holdHead h) ]
          , holdBody h
          , HH.div [ cls [ "card-send" ] ]
              [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AppCards, testId ("ai.chat.hold." <> h.id <> ".app") ] [ HH.text "Allow or deny in the app" ] ]
          ]
    | p.decide =
        let
          busy = elem h.id p.answering
          hid = "ai.chat.hold." <> h.id
        in
          HH.div [ cls [ "card", "hold", "decide" ], testId hid, HP.id (domId ("ask:" <> h.id)) ]
            [ HH.div [ cls [ "card-head" ] ] [ HH.text (holdHead h) ]
            , holdBody h
            , HH.div [ cls [ "card-send" ] ]
                [ HH.button [ cls [ "deny" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> HoldDecide h.id false, testId (hid <> ".deny") ] [ HH.text (holdDeny h) ]
                , HH.text " "
                , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> HoldDecide h.id true, testId (hid <> ".allow") ] [ HH.text (if busy then "Confirm on the Mac…" else holdAllow h <> "…") ]
                ]
            , HH.div [ cls [ "dim", "small" ] ] [ HH.text (if h.retry then "Retry opens a confirmation on this Mac; the agent tries again only after you click Allow there." else "Allow opens a confirmation on this Mac; nothing is allowed until you click Allow there.") ]
            , case p.cardError of
                Just e | e.id == h.id -> HH.div [ cls [ "send-error" ], testId (hid <> ".error") ] [ HH.text ("Not decided: " <> e.text) ]
                _ -> HH.text ""
            ]
    | otherwise =
        HH.div [ cls [ "card", "hold" ], testId ("ai.chat.hold." <> h.id), HP.id (domId ("ask:" <> h.id)) ]
          [ HH.div [ cls [ "card-head" ] ] [ HH.text (if h.worker /= "" then "Agent \"" <> h.worker <> "\" waits in the app" else if h.tool == "ExitPlanMode" then "A plan waits in the app" else "Waiting in the app") ]
          , holdBody h
          , HH.div [ cls [ "dim", "small" ] ] [ HH.text "Allow or deny it on the iPad or the Mac's Roundhouse; the board never decides." ]
          ]
  card c =
    let
      pk = fromMaybe emptyPick (M.lookup c.id p.picks)
      busy = elem c.id p.answering
      onTap = answersOnTap c
      opened = elem c.id p.cardsOpen
      many = Data.Array.length c.questions > 1
    in
      HH.div [ cls [ "card", "question", clsIf (not opened) "fold", clsIf many "many" ], testId ("ai.chat.question." <> c.id), HP.id (domId ("ask:" <> c.id)) ]
        ( [ HH.div [ cls [ "card-head" ] ]
              [ HH.span [] [ HH.text (if many then "Claude asks " <> show (Data.Array.length c.questions) <> " questions" else "Claude asks") ]
              -- #2005: on a phone the card is folded to its question on one line and its options (under 160 px), so his
              -- newest message and its ticks stay in view above it; this opens it whole (CSS shows it only on a phone)
              , HH.button
                  [ cls [ "card-fold", "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CardFold c.id
                  , HP.attr (HH.AttrName "aria-expanded") (if opened then "true" else "false"), testId ("ai.chat.question." <> c.id <> ".fold")
                  ]
                  [ HH.text (if opened then "Show less" else if many then "Answer" else "Show all") ]
              ]
          ]
            <> mapWithIndex (question c pk busy onTap) c.questions
            <>
              [ if not onTap || Set.member 0 pk.otherOpen then
                  HH.div [ cls [ "card-send" ] ]
                    [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled (busy || not (complete c pk)), HE.onClick \_ -> CardSend c.id, testId ("ai.chat.question." <> c.id <> ".send") ]
                        [ HH.text (if busy then "Sending…" else "Send") ]
                    ]
                else HH.text ""
              , case p.cardError of
                  Just e | e.id == c.id -> HH.div [ cls [ "send-error" ], testId ("ai.chat.question." <> c.id <> ".error") ] [ HH.text ("Not answered: " <> e.text) ]
                  _ -> HH.text ""
              ]
        )
  question c pk busy onTap qi q =
    HH.div [ cls [ "cq" ] ]
      ( [ HH.div [ cls [ "cq-head" ] ]
            ( (if q.header == "" then [] else [ HH.span [ cls [ "chip", "qhead" ] ] [ HH.text q.header ] ])
                <> (if q.multi then [ HH.span [ cls [ "dim", "small" ] ] [ HH.text "Pick any" ] ] else [])
            )
        , HH.div [ cls [ "cq-text" ] ] [ HH.text q.question ]
        ]
          <> mapWithIndex (option c pk busy onTap qi q.multi) q.options
          <>
            [ if Set.member qi pk.otherOpen then
                HH.input
                  [ cls [ "other" ]
                  , HP.value (fromMaybe "" (M.lookup qi pk.other))
                  , HP.id (otherId c.id qi)
                  , HP.placeholder "Your answer"
                  , HE.onValueInput (CardOtherInput c.id qi)
                  , HP.attr (HH.AttrName "aria-label") "Your answer"
                  , testId ("ai.chat.question." <> c.id <> "." <> show qi <> ".otherField")
                  ]
              else button [ "linkish" ] ("ai.chat.question." <> c.id <> "." <> show qi <> ".other") (CardOther c.id qi) "Other…"
            ]
      )
  option c pk busy onTap qi multi k o =
    let
      on = elem o.label (fromMaybe [] (M.lookup qi pk.picked))
    in
      HH.button
        [ cls [ "option", clsIf on "on" ]
        , HP.type_ HP.ButtonButton
        , HP.disabled busy
        , HE.onClick \_ -> CardPick c.id qi o.label
        , HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false")
        , testId ("ai.chat.question." <> c.id <> "." <> show qi <> "." <> show k)
        ]
        ( (if onTap then [] else [ HH.span [ cls [ "mark" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (if multi then (if on then "☑" else "☐") else (if on then "◉" else "○")) ] ])
            <> [ HH.span [ cls [ "opt" ] ] ([ HH.span [ cls [ "opt-label" ] ] [ HH.text o.label ] ] <> (if o.description == "" || o.description == o.label then [] else [ HH.span [ cls [ "opt-desc", "dim" ] ] [ HH.text o.description ] ])) ]
        )
  -- #1999: a message Send queued that has not landed: his bubble, with what it waits for in words (no ticks yet)
  pendingBubble o =
    HH.div [ cls [ "bubble", "mine", "pending" ], testId ("ai.chat.pending." <> show o.key) ]
      [ case o.chip of
          Just c -> HH.div [ cls [ "quote", "dim", "small" ] ] [ HH.text c ]
          Nothing -> HH.text ""
      , if o.words == "" then HH.text "" else ownWords o.words
      -- to-do #2291: his pictures in the box the sent message gives them (the same size), so the swap to it grows nothing
      , pictures ("ai.chat.pending." <> show o.key <> ".pics") p.images "Your picture" o.shots
      , fromCaption ("ai.chat.pending." <> show o.key) o.shotFrom
      , let rest = o.pics - Data.Array.length o.shots in if rest > 0 then HH.div [ cls [ "dim", "small" ] ] [ HH.text (show rest <> (if rest == 1 then " attachment" else " attachments")) ] else HH.text ""
      , HH.div ([ cls [ "meta", "pending-line" ] ] <> (if isJust p.replyLine then [] else [ HP.attr (HH.AttrName "role") "status" ]) <> [ testId ("ai.chat.pending." <> show o.key <> ".line") ]) [ HH.text o.line ] -- to-do #4293: the line over the box says it then, not both
      ]
  -- Roundhouse's TypingBubble: three dots that rise in turn, in an incoming bubble (the animation is CSS; still under reduced motion)
  typingBubble =
    HH.div [ cls [ "bubble", "theirs", "typing" ], testId "ai.chat.typing", HP.attr (HH.AttrName "role") "status", HP.attr (HH.AttrName "aria-label") "Claude is typing" ]
      [ HH.span [] [], HH.span [] [], HH.span [] [] ]
-- | To-do #1338: one note (or time line) and what its drawing reads besides the note itself. `look` sums up that part:
-- | its pictures' addresses and zoom, and its references' targets.
type Cell = { it :: Item, refs :: RefCtx, images :: Map String String, open :: Boolean, voice :: Boolean, busy :: Boolean, look :: String, qs :: Array NoteQ }

sameCell :: Cell -> Cell -> Boolean
sameCell a b = a.it == b.it && a.open == b.open && a.voice == b.voice && a.busy == b.busy && a.look == b.look && a.qs == b.qs

-- | The log's notes, each keyed (a note that came first stays its own element) and drawn by Halogen.HTML.lazy from a cell
-- | kept while it is equal (Utils.Memo.keep): the board's 1 s tick redrew every note, Markdown and all (about 85 ms with
-- | 340 notes on a fast Mac), and a long press waited behind it.
cells :: forall m. Props -> Array (Tuple String (H.ComponentHTML Action () m))
cells p = mapWithIndex cell its
  where
  its = itemsWith p.tz p.now p.traces p.rows -- #2010: his "Answered: …" lines in their place in time
  cell i it =
    let
      k = keyOf i it
    in
      Tuple k (HH.lazy itemView (keep sameCell k (cellOf it)))
  -- a time line takes its key from the note after it (there always is one)
  keyOf i = case _ of
    Separator s -> "sep:" <> s <> ":" <> maybe "" (keyOf (i + 1)) (index its (i + 1))
    Mine x -> x.key
    Theirs x -> x.key
    Trace x -> x.key
  cellOf it = case it of
    Separator _ -> base it false false "" []
    Trace _ -> base it false false "" []
    -- to-do #2271: his pictures get their box before they load (their size from when he sent them or saw them)
    Mine x -> let y = x { shots = map (sizedImage p.sizes) x.shots } in base (Mine y) false false (pics y.shots) []
    Theirs x -> base it (p.reactOpen == Just x.id) (elem x.id p.reacting) (pics x.images <> "|" <> refLook x.key x.text) (fromMaybe [] (M.lookup x.id p.noteQs))
  base it open busy look qs = { it, refs: p.refs, images: p.images, open, voice: voiced it, busy, look, qs }
  -- to-do #3096: the app listens for a reply to this one: its microphone is filled
  voiced it = case replyOf it, p.voiceTo of
    Just r, Just v -> sameReply r v
    _, _ -> false
  pics ims = joinWith "," (ims <#> \im -> im.id <> ":" <> show im.w <> "x" <> show im.h <> "=" <> fromMaybe "-" (M.lookup im.id p.images))
  refLook key text = joinWith "," (map (show <<< target p.refs) (keepOn ("refs:" <> key) text \_ -> refsIn text))

-- | The references in a note's words (outside web addresses), each as written.
refsIn :: String -> Array R.Piece
refsIn s = Links.cut s >>= \l -> if isJust l.href then [] else filter R.isRef (R.pieces l.text)

-- | Story #512: under a screenshot sent from another screen, where it is from.
fromCaption :: forall w i. String -> Maybe String -> HH.HTML w i
fromCaption id = case _ of
  Just f -> HH.div [ cls [ "shot-place" ], testId (id <> ".from") ] [ HH.text ("From " <> f) ]
  Nothing -> HH.text ""

itemView :: forall m. Cell -> H.ComponentHTML Action () m
itemView c = case c.it of
    Separator s -> HH.div [ cls [ "sep" ] ] [ HH.text s ]
    -- #2005: where a question card he answered was: what he answered, the question on its hover
    Trace x -> HH.div [ cls [ "sep", "trace" ], HP.title x.full, testId ("ai.chat.trace." <> x.key), HP.attr (HH.AttrName "role") "note" ] [ HH.text x.text ]
    Mine x ->
      HH.div [ cls [ "bubble", "mine", clsIf x.starred "starred" ], testId ("ai.chat.msg." <> show x.id), HP.id (domId ("msg:" <> show x.id)) ]
        [ quote ("ai.chat.msg." <> show x.id) x.replyTo
        , if x.text == "" then HH.text ""
          else ownWords x.text
        , pictures ("ai.chat.msg." <> show x.id <> ".pics") c.images "Your picture" x.shots
        , fromCaption ("ai.chat.msg." <> show x.id) x.shotFrom
        , if null x.files then HH.text "" else HH.div [ cls [ "files" ], testId ("ai.chat.msg." <> show x.id <> ".files") ] (map (\(f :: FileRef) -> HH.div [ cls [ "file-sent" ], HP.title f.path ] [ fileChip f.name f.size ]) x.files)
        , HH.div [ cls [ "meta" ] ]
            [ replyBtn ("ai.chat.msg." <> show x.id) "Reply to your message" (Mine x)
            , time ("ai.chat.msg." <> show x.id) x.at x.full
            , case x.origin of -- to-do #340: where he sent it from (iPad, iPhone, Web, Mac app, Mac terminal); none on an older row
                Just o | o /= "" -> HH.span [ cls [ "origin" ], HP.title ("Sent from " <> o), testId ("ai.chat.msg." <> show x.id <> ".origin") ] [ HH.text o ]
                _ -> HH.text ""
            , HH.span [ cls [ "mono" ] ] [ HH.text ("#" <> show x.id) ]
            , case x.tick of
                Just t -> let k = tickLook t in HH.span [ cls [ "tick", k.cls ], HP.attr (HH.AttrName "aria-label") k.label, HP.title k.label, testId ("ai.chat.tick." <> show x.id) ] [ HH.text k.text ]
                Nothing -> HH.text ""
            , case x.reaction of
                Just r -> HH.span [ cls [ "reaction" ] ] [ HH.text r ]
                Nothing -> HH.text ""
            , starBtn ("ai.chat.msg." <> show x.id) ("msg:" <> show x.id) x.starred
            ]
        ]
    Theirs x ->
      let
        open = c.open
        nid = "ai.chat.note." <> show x.id
        -- the proof folds under Details (to-do #2666)
        words = foldNote (if null c.qs then x.text else withoutQuestionLines x.text)
      in
        HH.div
          [ cls [ "bubble", "theirs", clsIf open "reacting", clsIf (x.reaction /= Nothing) "has-reaction", clsIf x.starred "starred" ]
          , testId nid
          , HP.id (domId ("note:" <> show x.id)) -- a to-do's note link jumps here (to-do #212)
          , HP.attr (HH.AttrName "data-press") (show x.id) -- its long press: Utils.Dom.watchLongPress (to-do #1257: no touch listener here)
          ]
          [ quote nid x.replyTo
          -- to-do #2015: in the bridge's away note ("#12 is saved…") a `#n` is his message: it links there, not to a to-do
          , if not (null c.qs) && trim words.shown == "" then HH.text "" else Markdown.renderRefs (if null c.qs && isAwayNote x.text then msgRefs c.refs else c.refs) words.shown
          , if null c.qs then HH.text "" else HH.div [ cls [ "note-qs" ] ] (map (noteQ nid) c.qs)
          , pictures ("ai.chat.images." <> show x.id) c.images "Picture from Claude" x.images
          , if words.details == "" then HH.text "" else Markdown.detailsFold (nid <> ".details") [ Markdown.renderRefs c.refs words.details ]
          , HH.div [ cls [ "meta" ] ]
              [ case x.reaction of
                  Just r -> HH.button [ cls [ "reaction", "reaction-badge" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReactMenu x.id, HP.title "Your reaction: change it or take it off", testId (nid <> ".reaction") ] [ HH.text r ]
                  Nothing -> HH.text ""
              , replyBtn nid "Reply to this note" (Theirs x)
              , time nid x.at x.full
              , HH.button
                  [ cls [ "react-btn" ]
                  , HP.type_ HP.ButtonButton
                  , HE.onClick \_ -> ReactMenu x.id
                  , HP.title "React"
                  , HP.attr (HH.AttrName "aria-label") "React to this note"
                  , HP.attr (HH.AttrName "aria-expanded") (if open then "true" else "false")
                  , testId (nid <> ".react")
                  ]
                  [ HH.text "⋯" ]
              , starBtn nid ("note:" <> show x.id) x.starred
              ]
          , if open then
              HH.div [ cls [ "react-bar" ], HP.id ("react-bar-" <> show x.id), HP.attr (HH.AttrName "role") "toolbar", HP.attr (HH.AttrName "aria-label") "Reactions", testId (nid <> ".bar") ]
                (mapWithIndex (\k e -> reactOpt nid x.id x.reaction k e) reactions)
            else HH.text ""
          ]
  where
  -- #1999: a question Claude asked in this note (--ask): its options while open, how it ended once it has
  noteQ nid q =
    let
      qid = nid <> ".q." <> show q.id
      opts busy = HH.div [ cls [ "note-q-options" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") q.question ]
        ( mapWithIndex
            ( \k o -> HH.button
                [ cls [ "option" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> AnswerNote q.id o.value
                , HP.title ("Answer \"" <> o.label <> "\""), testId (qid <> "." <> show k)
                ]
                ([ HH.span [ cls [ "opt" ] ] [ HH.span [ cls [ "opt-label" ] ] [ HH.text o.label ] ] ] <> (if o.recommended then [ HH.span [ cls [ "q-status", "q-rec" ] ] [ HH.text "Recommended" ] ] else []))
            )
            q.options
        )
      status word wcls line = HH.div [ cls [ "note-q-status" ], testId (qid <> ".status"), HP.attr (HH.AttrName "role") "status" ]
        [ HH.span [ cls [ "q-status", wcls ] ] [ HH.text word ], HH.span [ cls [ "note-q-line" ] ] [ HH.text line ] ]
    in
      HH.div [ cls [ "note-q", clsIf (settled q.look) "settled" ], testId qid ]
        ( [ HH.div [ cls [ "cq-text" ] ] [ HH.text q.question ] ]
            <> case q.look of
              Open line -> [ opts false, HH.div [ cls [ "note-q-line", "dim", "small" ], testId (qid <> ".when") ] [ HH.text line ] ]
              Sending -> [ opts true, HH.div [ cls [ "note-q-line", "dim", "small" ], HP.attr (HH.AttrName "role") "status" ] [ HH.text "Sending your answer…" ] ]
              Queued o -> [ status "Waiting to send" "q-info" ("Your answer: " <> o <> ". It goes by itself, once, when the bridge answers") ]
              Sent o -> [ status "Sent" "q-ok" ("Your answer: " <> o) ]
              Settled st -> [ status st.word st.cls st.line ]
            <> case q.error of
              Just e | ask@[ _, _ ] <- askApproval (qid <> ".approve") e -> [ HH.div [ cls [ "send-error" ], testId (qid <> ".error") ] ([ HH.text e ] <> ask) ] -- to-do #3653
              Just e -> [ HH.div [ cls [ "send-error" ], testId (qid <> ".error") ] [ HH.text ("Not sent: " <> e <> ". Tap an answer to try again.") ] ]
              Nothing -> []
        )
  -- story #212: one tap stars the message, the same tap takes the star off (shown on hover with a mouse, always on a
  -- touch screen, and always while it is starred)
  starBtn tid key on =
    HH.button
      [ cls [ "star-btn", clsIf on "on" ]
      , HP.type_ HP.ButtonButton
      , HE.onClick \_ -> StarMsg key (not on)
      , HP.title (if on then "Starred: tap to take the star off" else "Star: keep it in Starred")
      , HP.attr (HH.AttrName "aria-label") (if on then "Remove star" else "Star this message")
      , HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false")
      , testId (tid <> ".star")
      ]
      [ starIcon on ]
  -- a bubble's time: small and quiet, the full date and time on hover
  time tid at full = HH.time [ cls [ "time" ], HP.title full, testId (tid <> ".time") ] [ HH.text at ]
  -- #2013: Reply under a bubble (shown on hover with a mouse, always on a touch screen), as Roundhouse's Reply
  replyBtn tid label it = case replyOf it of
    Just r -> HH.span [ cls [ "reply-pair" ] ] [ HH.button [ cls [ "reply-btn" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyTo r, HP.title "Reply", HP.attr (HH.AttrName "aria-label") label, testId (tid <> ".reply") ] [ replyIcon, HH.span [ cls [ "reply-btn-word" ] ] [ HH.text " Reply" ] ], voiceBtn tid c.voice r ]
    Nothing -> HH.text ""
  -- the quote a bubble answers: who and its first words, as Roundhouse's quote strip
  quote tid = case _ of
    Just q | q.snippet /= "" || q.id > 0 ->
      let
        words = [ HH.span [ cls [ "quote-who" ] ] [ HH.text (quoteShown q).who ], HH.span [ cls [ "quote-text" ] ] [ HH.text (quoteText (quoteShown q).text) ] ]
      in
        case StayReply.quoteKey q of -- to-do #4293: a message's quote goes to it
          Just key -> HH.button [ cls [ "quote", "quote-go" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> QuoteShow key (tid <> ".quote"), HP.title "Show the message this answers", testId (tid <> ".quote") ] words
          Nothing -> HH.div [ cls [ "quote" ], testId (tid <> ".quote") ] words
    _ -> HH.text ""
  reactOpt nid id was k e =
    let
      on = was == Just e
    in
      HH.button
        [ cls [ "react-opt", clsIf on "on" ]
        , HP.type_ HP.ButtonButton
        , HP.disabled c.busy
        , HE.onClick \_ -> React id e
        , HP.title (if on then reactionName e <> ": take it off" else reactionName e)
        , HP.attr (HH.AttrName "aria-label") (reactionName e)
        , HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false")
        , testId (nid <> ".react." <> show k)
        ]
        [ HH.text e ]

-- | A card's "Other…" field (to-do #1290: focused and brought into view when it opens).
otherId :: String -> Int -> String
otherId id qi = "other-" <> id <> "-" <> show qi

-- | A decidable card's head (--mac-confirm): the bridge's (cardtext.mjs cardHead), else these words (an older bridge).
holdHead :: Hold -> String
holdHead h
  | Just t <- h.head = agentWords t -- to-do #2017: Agent, as the Work tab says
  | h.retry = "Agent \"" <> (if h.worker == "" then "an agent" else h.worker) <> "\" was refused"
  | h.kind == "blocked" && h.worker /= "" = "Auto mode blocked agent \"" <> h.worker <> "\""
  | h.kind == "blocked" = "Auto mode blocked this"
  | h.worker /= "" = "Agent \"" <> h.worker <> "\" asks to use " <> h.tool
  | h.tool == "ExitPlanMode" = "Claude asks you to approve its plan"
  | otherwise = "Claude asks to use " <> h.tool

-- | The card's buttons: the bridge's words (cardtext.mjs cardButtons), else these (an older bridge). The board's Allow
-- | opens a confirmation on the Mac, so it gets "…".
holdAllow :: Hold -> String
holdAllow h = fromMaybe (if h.retry then "Retry" else "Allow") h.allow

holdDeny :: Hold -> String
holdDeny h = fromMaybe (if h.retry || h.kind == "blocked" then "Leave it" else "Deny") h.deny

-- | A card's second line: the tool and what it runs, whole (a worker's as the main session's).
holdLine :: Hold -> String
holdLine h = h.tool <> (if h.summary == "" then "" else ": " <> h.summary) <> (if h.retry then (if h.reason == "" then "" else " — " <> h.reason) <> ". Let it retry?" else "")

-- | A card's first line: the call's own plain-words description, else a phrase from the tool (the same one the hook falls back to).
holdWhat :: Hold -> String
holdWhat h
  | trim h.what /= "" = trim h.what
  | h.tool == "Bash" = "Run a shell command"
  | h.tool == "ExitPlanMode" = "Approve Claude's plan"
  | h.tool == "" = "Do something"
  | otherwise = "Use " <> h.tool

-- | The raw command (or path, or plan text) the card is about; shown below the words, never first.
holdCmd :: Hold -> String
holdCmd h = trim h.summary

-- | Why it is held: the refusal's reason on a blocked or refused card, and the retry question.
holdWhy :: Hold -> String
holdWhy h = (if h.reason == "" || not (h.retry || h.kind == "blocked") then "" else "Blocked because: " <> h.reason) <> (if h.retry then (if h.reason == "" then "" else " ") <> "Let it retry?" else "")

-- | Longer than three lines of the card (about 60 characters each): worth a Show all toggle.
cmdLong :: String -> Boolean
cmdLong c = length c > 150 || length (Str.replaceAll (Str.Pattern "\n") (Str.Replacement "") c) < length c - 2

-- | What an approval card shows, in the order it shows it. The ONLY input to `cardView`, so no view can draw the command
-- | without the plain words (the same shape as bridge/cardtext.mjs cardText).
type CardText = { what :: String, command :: String, why :: String }

cardTextOf :: Hold -> CardText
cardTextOf h = { what: holdWhat h, command: holdCmd h, why: holdWhy h }

-- | The plain words first, in normal text; then the raw command, small and monospace, cut to 3 lines (Show all opens it); then why.
cardView :: forall w i. String -> CardText -> HH.HTML w i
cardView id t =
  HH.div [ cls [ "hold-body" ] ]
    ( [ HH.div [ cls [ "hold-what" ], testId ("ai.chat.hold." <> id <> ".what") ] [ HH.text t.what ] ]
        <>
          ( if t.command == "" then []
            else
              [ HH.div [ cls [ "cmd" ] ]
                  ( [ HH.input [ HP.type_ HP.InputCheckbox, cls [ "cmd-more" ], HP.id ("cmd-" <> id) ]
                    , HH.pre [ cls [ "cmd-text", "mono", "dim" ], testId ("ai.chat.hold." <> id <> ".cmd") ] [ HH.text t.command ]
                    ]
                      <> (if cmdLong t.command then [ HH.label [ cls [ "cmd-toggle", "small" ], HP.for ("cmd-" <> id) ] [] ] else [])
                  )
              ]
          )
        <> (if t.why == "" then [] else [ HH.div [ cls [ "dim", "small" ], testId ("ai.chat.hold." <> id <> ".why") ] [ HH.text t.why ] ])
    )

-- | Story #212: the Starred list in place of the conversation: newest message first, who and when, its first words; a
-- | tap opens it in the chat; ★ takes the star off. A message the bridge no longer holds shows its kept words, no jump.
starredView :: forall w. Props -> HH.HTML w Action
starredView p =
  HH.div [ cls [ "chat", "starred-view" ], testId "ai.chat.starred" ]
    [ HH.ul [ cls [ "chatlog", "starred-log" ], testId "ai.chat.starred.list" ]
        ( if not p.starsLoaded then [ HH.li [ cls [ "empty" ] ] [ HH.text "Loading…" ] ]
          else if null p.stars then [ HH.li [ cls [ "empty" ], testId "ai.chat.starred.empty" ] [ HH.text "No starred messages yet. Star a message to keep it here." ] ]
          else map row p.stars
        )
    ]
  where
  row st =
    let
      key = st.kind <> ":" <> show st.id
      ln = starLine p.tz p.now st
      tid = "ai.chat.starred." <> st.kind <> "." <> show st.id
      head = HH.span [ cls [ "starred-head" ] ] [ HH.span [ cls [ "starred-who" ] ] [ HH.text ln.who ], HH.time [ cls [ "time" ], HP.title ln.full, testId (tid <> ".time") ] [ HH.text ln.at ] ]
      body = HH.span [ cls [ "starred-text" ] ] [ HH.text (if st.text == "" then "(a picture)" else st.text) ]
    in
      HH.li [ cls [ "starred-row", clsIf (st.kind == "msg") "mine" ], testId tid ]
        [ if st.gone then HH.div [ cls [ "starred-open", "gone" ] ] [ head, body, HH.span [ cls [ "dim", "small" ] ] [ HH.text "No longer in the chat" ] ]
          else HH.button [ cls [ "starred-open" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> StarJump key, HP.title "Show it in the chat", testId (tid <> ".open") ] [ head, body ]
        , HH.button
            [ cls [ "star-btn", "on" ]
            , HP.type_ HP.ButtonButton
            , HE.onClick \_ -> StarMsg key false
            , HP.title "Take the star off"
            , HP.attr (HH.AttrName "aria-label") "Remove star"
            , HP.attr (HH.AttrName "aria-pressed") "true"
            , testId (tid <> ".star")
            ]
            [ starIcon true ]
        ]

-- | Story #212: the star, an inline stroke icon (the style guide: inline stroke icons on the web, no glyphs): outlined when
-- | off, filled when on, in the button's own colour. Sized by the text (CSS: 1.15em), so Huge text makes it bigger too.
starIcon :: forall w i. Boolean -> HH.HTML w i
starIcon on =
  SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 16.0, SA.height 16.0, SA.classes [ HH.ClassName "star-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
    [ SE.path
        [ SA.d
            [ SA.m SA.Abs 8.0 1.3, SA.l SA.Abs 9.7 5.95, SA.l SA.Abs 14.66 6.14, SA.l SA.Abs 10.76 9.2, SA.l SA.Abs 12.11 13.96
            , SA.l SA.Abs 8.0 11.2, SA.l SA.Abs 3.89 13.96, SA.l SA.Abs 5.24 9.2, SA.l SA.Abs 1.34 6.14, SA.l SA.Abs 6.3 5.95, SA.z
            ]
        , SA.fill (if on then SA.Named "currentColor" else SA.Named "none")
        , SA.stroke (SA.Named "currentColor")
        , SA.strokeWidth 1.4
        , HP.attr (HH.AttrName "stroke-linejoin") "round"
        ]
    ]

-- | A file (story #277): its type (the extension in capitals, else FILE) in a small document outline, its name and size.
-- | The style guide: no emoji in UI, so the type is a drawn label, not a picture.
fileChip :: forall w i. String -> String -> HH.HTML w i
fileChip name size =
  HH.span [ cls [ "file-chip" ] ]
    [ HH.span [ cls [ "file-type" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (fileType name) ]
    , HH.span [ cls [ "file-text" ] ]
        [ HH.span [ cls [ "file-name" ] ] [ HH.text name ]
        , HH.span [ cls [ "file-size", "dim", "small" ] ] [ HH.text size ]
        ]
    ]

-- | The attach button's paperclip: an inline stroke icon (the style guide: no emoji in UI), in the button's colour.
clipIcon :: forall w i. HH.HTML w i
clipIcon =
  SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 18.0, SA.height 18.0, SA.classes [ HH.ClassName "clip-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
    [ SE.path [ HP.attr (HH.AttrName "d") "M13.2 7.6l-5 5a3.2 3.2 0 0 1-4.5-4.5l5.2-5.2a2.1 2.1 0 0 1 3 3L6.6 11a1.1 1.1 0 0 1-1.5-1.5l4.6-4.6", SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.4, HP.attr (HH.AttrName "stroke-linecap") "round", HP.attr (HH.AttrName "stroke-linejoin") "round" ] ]

-- | One line of the note over the box (story #277 UI review): one that says something was left out or not found is in
-- | the warn colour with its sign, never colour alone.
noteLine :: forall w i. String -> HH.HTML w i
noteLine l
  | isJust (Str.stripPrefix (Str.Pattern "Couldn't") l) || isJust (Str.stripPrefix (Str.Pattern "Can't") l) = HH.div [ cls [ "note-line", "warn" ] ] [ HH.span [ cls [ "note-sign" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "⚠ " ], HH.text l ]
  | otherwise = HH.div [ cls [ "note-line" ] ] [ HH.text l ]

-- | #1999: a note's question that has ended (answered, expired, closed): no buttons, how it ended.
settled :: QLook -> Boolean
settled = case _ of
  Settled _ -> true
  _ -> false
