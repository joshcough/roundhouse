-- | Changes on a Work or MRs row (story #322): a sheet over the board, full screen on a phone. First the changed files
-- | with their +/- counts (a file that may hold secrets is named but never opened; one too big says so with its
-- | counts); a tap opens one file's diff, its long lines wrapped (no sideways scroll). A tap on a line, or "Comment on
-- | this file", opens a box under it; saved comments wait at the foot, where Send puts them all in chat as one message.
module Component.DiffPanel
  ( sheet
  ) where

import Prelude

import Bridge.Types.Diff (Anchor, Comment, DiffEntry, DiffFile, DiffLine, DiffList, DiffSheet, Loadable(..))
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.Capture (Camera, beside)
import Component.DiffHelpers (anchorKey, canSave, commentFor, countsText, entryNote, factsLine, fileComments, hunkWords, lineNumber, pathParts, quoteOf, sendLabel, targetWords, waitingCount)
import Component.View (testId)
import Data.Array (concatMap, length, nub, null)
import Data.Maybe (Maybe(..), isJust, maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

type Props = { sheet :: DiffSheet, comments :: Array Comment }

attr :: forall r i. String -> String -> HP.IProp r i
attr k v = HP.attr (HH.AttrName k) v

sheet :: forall w. Maybe Camera -> Props -> HH.HTML w Action
sheet camera p =
  HH.div [ cls [ "sheet", "diff-sheet" ], testId "board.diff", attr "role" "dialog", attr "aria-label" ("Changes: " <> targetWords s.target) ]
    [ HH.div [ cls [ "sheet-body" ] ] $
        [ HH.div [ cls [ "diff-head" ] ]
            ( ( case s.file of
                  Just _ -> [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffBack, testId "board.diff.back" ] [ HH.text "Back to files" ] ]
                  Nothing -> []
              )
                <>
                  [ HH.h2 [ cls [ "diff-title" ] ] ((if isJust s.file then [] else [ HH.span [ cls [ "dim" ] ] [ HH.text "Changes: " ] ]) <> [ HH.text (targetWords s.target) ]) -- in a file, the name alone (a phone at Huge has room for little)
                  , beside camera "changes" $ HH.button [ cls [ "chip", "diff-close" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffClose, testId "board.diff.close" ] [ HH.text "Close" ]
                  ]
            )
        , HH.div [ cls [ "diff-main" ] ]
            ( case s.file of
                Nothing -> listView p s.list
                Just f -> fileView p f.path f.view
            )
        ]
          <> foot p
    ]
  where
  s = p.sheet

listView :: forall w. Props -> Loadable DiffList -> Array (HH.HTML w Action)
listView p = case _ of
  Reading -> [ HH.p [ cls [ "dim" ], testId "board.diff.loading" ] [ HH.text "Reading the changes…" ] ]
  NotRead e -> [ HH.p [ cls [ "warn" ], testId "board.diff.fail", attr "role" "status" ] [ HH.text e ], HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffOpen p.sheet.target, testId "board.diff.retry" ] [ HH.text "Try again" ] ]
  Got l ->
    [ HH.p [ cls [ "dim", "diff-facts" ], testId "board.diff.facts" ] [ HH.text (factsLine l) ] ]
      <>
        if null l.files then [ HH.p [ cls [ "empty" ], testId "board.diff.none" ] [ HH.text ("Nothing differs from " <> (if l.base == "" then "its base" else l.base) <> ".") ] ]
        else
          [ HH.p [ cls [ "dim", "diff-hint" ] ] [ HH.text "Tap a file to read its changes and comment on a line." ]
          , HH.ul [ cls [ "diff-files" ], testId "board.diff.files" ] (map (fileRow p) l.files)
          ]
            <> (if l.more > 0 then [ HH.p [ cls [ "dim" ], testId "board.diff.more" ] [ HH.text ("and " <> show l.more <> " more " <> (if l.more == 1 then "file" else "files") <> " not listed") ] ] else [])

fileRow :: forall w. Props -> DiffEntry -> HH.HTML w Action
fileRow p e =
  HH.li_
    [ if e.hidden then HH.div [ cls [ "diff-file", "is-hidden" ], testId ("board.diff.file." <> e.path) ] inner
      else HH.button [ cls [ "diff-file" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffPick e.path, testId ("board.diff.file." <> e.path), attr "aria-label" (e.path <> ", " <> words) ] inner
    ]
  where
  parts = pathParts e.path
  n = length (fileComments e.path p.comments)
  note = entryNote e
  words = (if e.hidden then "" else show e.added <> " added, " <> show e.removed <> " removed") <> (if note == "" then "" else ", " <> note) <> (if n > 0 then ", " <> show n <> " comments" else "")
  inner =
    [ HH.span [ cls [ "diff-path" ] ] [ HH.span [ cls [ "dim" ] ] [ HH.text parts.dir ], HH.span [ cls [ "diff-name" ] ] [ HH.text parts.name ] ]
    , HH.span [ cls [ "diff-file-facts" ] ]
        ( (if e.hidden || e.binary then [] else counts e)
            <> (if note == "" then [] else [ HH.span [ cls [ "dim" ] ] [ HH.text note ] ])
            <> (if n > 0 then [ HH.span [ cls [ "diff-count" ] ] [ HH.text (show n <> (if n == 1 then " comment" else " comments")) ] ] else [])
        )
    ]

fileView :: forall w. Props -> String -> Loadable DiffFile -> Array (HH.HTML w Action)
fileView p path = case _ of
  Reading -> [ pathLine Nothing, HH.p [ cls [ "dim" ], testId "board.diff.loading" ] [ HH.text "Reading this file…" ] ]
  NotRead e -> [ pathLine Nothing, HH.p [ cls [ "warn" ], testId "board.diff.fail", attr "role" "status" ] [ HH.text e ], HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffPick path, testId "board.diff.retry" ] [ HH.text "Try again" ] ]
  Got f ->
    [ pathLine (Just f.entry)
    ]
      -- the file's own comment: its button while there is none (a saved one has its own Edit and Delete)
      <> (if isJust (commentFor (anchorKey fileAnchor) p.comments) || map (anchorKey <<< _.anchor) p.sheet.editing == Just (anchorKey fileAnchor) then [] else [ HH.div [ cls [ "diff-file-bar" ] ] [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffEdit fileAnchor, testId "board.diff.fileComment" ] [ HH.text "Comment on this file" ] ] ])
      <> commentBlock p fileAnchor
      <>
        if f.entry.tooBig then [ HH.p [ cls [ "warn" ], testId "board.diff.tooBig" ] [ HH.text ("Too big to show here: " <> countsText f.entry.added f.entry.removed <> " lines. Read it in the repo on the Mac.") ] ]
        else if f.entry.binary then [ HH.p [ cls [ "dim" ], testId "board.diff.binary" ] [ HH.text "A binary file: nothing to show as text." ] ]
        else if null f.lines then [ HH.p [ cls [ "dim" ] ] [ HH.text "No line changes (a rename or a mode change)." ] ]
        else
          [ HH.p [ cls [ "dim", "diff-hint" ] ] [ HH.text "Tap a line to comment on it." ]
          , HH.div [ cls [ "diff-lines" ], testId "board.diff.lines" ] (concatMap (lineRow p path) f.lines)
          ]
  where
  fileAnchor = { file: path, line: Nothing, quote: "" }
  pathLine me =
    HH.div [ cls [ "diff-path-line" ] ]
      ( [ HH.span [ cls [ "diff-path", "mono" ], testId "board.diff.path" ] [ HH.text path ] ]
          <> maybe [] (\e -> if e.hidden || e.binary then [] else counts e) me
      )

lineRow :: forall w. Props -> String -> DiffLine -> Array (HH.HTML w Action)
lineRow p path l = case lineNumber l of
  Nothing -> [ HH.div [ cls [ "diff-line", "k-h" ] ] [ HH.span [ cls [ "diff-num" ] ] [], HH.span [ cls [ "diff-sign" ] ] [], HH.span [ cls [ "diff-text" ] ] [ HH.text (hunkWords l.t) ] ] ]
  Just ln ->
    let
      a = { file: path, line: Just ln, quote: quoteOf l }
      has = isJust (commentFor (anchorKey a) p.comments)
    in
      [ HH.button
          [ cls [ "diff-line", "k-" <> l.k, clsIf has "has-comment" ]
          , HP.type_ HP.ButtonButton
          , HE.onClick \_ -> DiffEdit a
          , testId ("board.diff.line." <> ln.side <> "." <> show ln.n)
          , attr "aria-label" ((if l.k == "a" then "Added line " else if l.k == "r" then "Removed line " else "Line ") <> show ln.n <> ": " <> l.t <> ". Comment on it")
          ]
          [ HH.span [ cls [ "diff-num" ] ] [ HH.text (show ln.n) ]
          , HH.span [ cls [ "diff-sign" ], attr "aria-hidden" "true" ] [ HH.text (if l.k == "a" then "+" else if l.k == "r" then "\x2212" else "") ]
          , HH.span [ cls [ "diff-text" ] ] [ HH.text l.t ]
          ]
      ]
        <> commentBlock p a

-- | Under a line (or the file's bar): the box while it is open there, else its saved comment with Edit and Delete.
commentBlock :: forall w. Props -> Anchor -> Array (HH.HTML w Action)
commentBlock p a = case p.sheet.editing of
  Just e | anchorKey e.anchor == k ->
    let
      ok = canSave p.sheet.target a e.text p.comments
    in
      [ HH.div [ cls [ "diff-box" ], testId "board.diff.box" ]
          ( [ HH.textarea [ cls [ "diff-input" ], HP.id "diff-input", HP.value e.text, HE.onValueInput DiffEditInput, attr "aria-label" (if a.line == Nothing then "Comment on this file" else "Comment on this line"), HP.placeholder (if a.line == Nothing then "Your comment on this file" else "Your comment on this line"), HP.rows 3, testId "board.diff.input", HP.autofocus true ] ]
              <> (if ok then [] else [ HH.p [ cls [ "warn" ], testId "board.diff.tooLong" ] [ HH.text "That is more than one message holds: send these comments first." ] ])
              <>
                [ HH.div [ cls [ "diff-box-actions" ] ]
                    [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffEditCancel, testId "board.diff.cancel" ] [ HH.text "Cancel" ]
                    , HH.button [ cls [ "chip", "diff-save" ], HP.type_ HP.ButtonButton, HP.disabled (not ok), HE.onClick \_ -> DiffEditSave, testId "board.diff.save" ] [ HH.text (if has then "Save changes" else "Save comment") ]
                    ]
                ]
          )
      ]
  _ -> case commentFor k p.comments of
    Just c ->
      [ HH.div [ cls [ "diff-comment" ], testId ("board.diff.comment." <> k) ]
          [ HH.p [ cls [ "diff-comment-text" ] ] [ HH.text c.text ]
          , if p.sheet.deleteAsk == Just k then
              HH.div [ cls [ "diff-box-actions", "diff-delete-ask" ], testId "board.diff.deleteAsk" ]
                [ HH.span [ cls [ "diff-ask-text" ] ] [ HH.text "Delete this comment?" ]
                -- Keep it where Delete was, so a double tap never deletes
                , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffDeleteAnswer true, testId "board.diff.deleteYes" ] [ HH.text "Delete" ]
                , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffDeleteAnswer false, testId "board.diff.deleteKeep" ] [ HH.text "Keep it" ]
                ]
            else
              HH.div [ cls [ "diff-box-actions" ] ]
                [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffEdit a, testId "board.diff.edit", HP.id ("diff-edit:" <> k) ] [ HH.text "Edit" ]
                , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffDelete k, testId "board.diff.delete" ] [ HH.text "Delete" ]
                ]
          ]
      ]
    Nothing -> []
  where
  k = anchorKey a
  has = isJust (commentFor k p.comments)

-- | The foot: what is waiting and Send (Primary), Discard (asks first); "Sent" after a send; a failed send's line.
-- | Nothing at all while there is nothing to send and nothing was sent (the hints above already say how to comment).
foot :: forall w. Props -> Array (HH.HTML w Action)
foot p =
  if n == 0 && s.sent == 0 then []
  else
      [ HH.div [ cls [ "diff-foot" ], testId "board.diff.foot" ]
          ( if s.discardAsk then
              [ HH.span [ cls [ "diff-foot-text" ] ] [ HH.text ("Discard " <> show n <> (if n == 1 then " comment? It has" else " comments? They have") <> " not been sent.") ]
              , HH.div [ cls [ "diff-foot-actions" ] ]
                  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffDiscardAsk false, testId "board.diff.discardCancel" ] [ HH.text (if n == 1 then "Keep it" else "Keep them") ]
                  , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffDiscard, testId "board.diff.discardYes" ] [ HH.text "Discard" ]
                  ]
              ]
            else if n == 0 then
              [ HH.span [ cls [ "diff-foot-text" ], testId "board.diff.sent", attr "role" "status" ]
                  [ HH.text ("Sent " <> show s.sent <> (if s.sent == 1 then " comment" else " comments") <> " to chat as one message. " <> (if s.target.kind == "agent" then "Claude reads it there and passes it on to the agent." else "Claude reads it there.")) ]
              , HH.div [ cls [ "diff-foot-actions" ] ]
                  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffToChat, testId "board.diff.toChat" ] [ HH.text "Open chat" ] ]
              ]
            else
              [ HH.span [ cls [ "diff-foot-text" ] ]
                  ( [ HH.text (show n <> (if n == 1 then " comment" else " comments") <> " ready to send, in " <> show files <> (if files == 1 then " file." else " files.")) ]
                      <> maybe [] (\e -> [ HH.span [ cls [ "warn", "diff-send-error" ], testId "board.diff.sendError", attr "role" "status" ] [ HH.text (" Not sent: " <> e) ] ]) s.error
                  )
              , HH.div [ cls [ "diff-foot-actions" ] ]
                  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled s.sending, HE.onClick \_ -> DiffDiscardAsk true, testId "board.diff.discard" ] [ HH.text "Discard" ]
                  , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled s.sending, HE.onClick \_ -> DiffSend, testId "board.diff.send" ] [ HH.text (if s.sending then "Sending…" else if isJust s.error then "Try again" else sendLabel n) ]
                  ]
              ]
          )
      ]
  where
  s = p.sheet
  -- what Send would send: the saved comments and the open box's text (Send saves it first)
  n = waitingCount s.target s.editing p.comments
  files = length (nub (map _.file p.comments <> maybe [] (\e -> if n > length p.comments then [ e.anchor.file ] else []) s.editing))

-- | "+5 −0": a zero in dim, so nothing removed never reads as red.
counts :: forall w i. DiffEntry -> Array (HH.HTML w i)
counts e =
  [ HH.span [ cls [ "diff-add", clsIf (e.added == 0) "is-zero" ] ] [ HH.text ("+" <> show e.added) ]
  , HH.span [ cls [ "diff-rem", clsIf (e.removed == 0) "is-zero" ] ] [ HH.text ("\x2212" <> show e.removed) ]
  ]
