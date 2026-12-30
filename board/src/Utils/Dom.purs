module Utils.Dom
  ( focusSel
  , scrollIntoViewById
  , placeReactBar
  , revealOpened
  , revealMenu
  , focusNoScroll
  , scrollStartById
  , revealTab
  , scrollTopOf
  , keepLanePlace
  , backToLanePlace
  , scrollTopSel
  , touchKeyboard
  , fingerTyping
  , isTyping
  , watchTyping
  , flashById
  , focusById
  , focusMoved
  , matchesAny
  , pointerOrFocusIn
  , focusedTestId
  , refocusTestId
  , focusTestId
  , revealWorkRow
  , boxToEnd
  , sheetOpened
  , trapTab
  , trapTabIn
  , setVar
  , pointerX
  , capturePointer
  , pageHidden
  , toEnd
  , pointerY
  , boundingRect
  , Box
  , onControl
  , pointerButton
  , pointerButtons
  , inLaneMenu
  , inReactBar
  , keyboardFocused
  , copyText
  , growComposer
  , watchUserScroll
  , userScrolling
  , userActed
  , watchLongPress
  , watchTouches
  , chatAtEnd
  , revealOther
  , keepAtEnd
  , watchChatEnd
  , chatMovedUp
  ) where

import Prelude

import Effect (Effect)
import Web.DOM.Element (Element)
import Web.Event.Event (Event)

foreign import scrollIntoViewById :: String -> Effect Unit
foreign import scrollStartById :: String -> Effect Unit
-- | To-do #2204: after the draw, a row just opened low in its lane scrolls up just enough to show why it waits.
foreign import revealOpened :: String -> Effect Unit
foreign import revealMenu :: String -> Effect Unit
-- | To-do #2198 (UI review): the focus on a sheet's button without scrolling the sheet to it (the Keys sheet opened at its end).
foreign import focusNoScroll :: String -> Effect Unit
-- | Story #197: each output box the selector finds keeps its newest lines in view, unless he scrolled up in it to read
-- | (then it stays where he left it until he scrolls back to the end); one in a folded <details> goes to its end when
-- | it opens. Once per element; elements drawn later are picked up by the next call.
foreign import keepAtEnd :: String -> Effect Unit
foreign import revealTab :: String -> Effect Unit

-- | A lane scrolled back to its top (its slug: plan).
foreign import scrollTopOf :: String -> Effect Unit
-- | To-do #2494: where a lane's list is scrolled to, kept before a page opens over it, and put back when it closes.
foreign import keepLanePlace :: String -> Effect Unit
foreign import backToLanePlace :: String -> Effect Unit
-- | Story #322: the first element a CSS selector names scrolled back to its top (the Changes sheet, on a new file).
foreign import scrollTopSel :: String -> Effect Unit
-- | #159: the element's .flash class for 1.8 s (the highlight of a linked card; rows flash through the board's state).
foreign import flashById :: String -> Effect Unit
foreign import focusById :: String -> Effect Unit
foreign import focusMoved :: String -> String -> Effect Unit
-- | Whether anything on the page matches this selector now (to-do #2133: is the toast under the mouse or the keyboard).
foreign import matchesAny :: String -> Effect Boolean
-- | To-do #2475: the pointer is over the element (a device that hovers; a finger's last tap never counts) or the keyboard's focus is in it.
foreign import pointerOrFocusIn :: String -> Effect Boolean
-- | The control the keyboard's focus is on, by its test id ("" for none); and the focus put back on one when a redraw dropped it.
foreign import focusedTestId :: Effect String
foreign import refocusTestId :: String -> Effect Unit
foreign import focusSel :: String -> Effect Unit
foreign import focusTestId :: String -> Effect Unit
foreign import revealWorkRow :: String -> Effect Unit
foreign import boxToEnd :: String -> Effect Unit
-- | The profile sheet opened: remember what had the focus, give it back when the sheet is gone.
foreign import sheetOpened :: Effect Unit
-- | Tab or Shift+Tab inside the open profile sheet wraps at its ends (true: it moved the focus itself).
foreign import trapTab :: Event -> Effect Boolean
-- | The same inside the element the selector finds (story #357: the header's Claude menu); false when there is none.
foreign import trapTabIn :: String -> Event -> Effect Boolean
foreign import setVar :: Element -> String -> String -> Effect Unit
foreign import pointerX :: Event -> Number
foreign import capturePointer :: Event -> Effect Unit
foreign import pageHidden :: Effect Boolean

-- | To-do #2726: the chat log to its end, but never past an unread message (Utils.Unread).
foreign import toEnd :: Element -> Effect Unit
-- | To-do #1013: his finger on the page, or the fling after it (or a wheel) still moving a list. Installed once (Init).
foreign import watchUserScroll :: Effect Unit
-- | True while he touches the page or a scroll he started is still moving: no programmatic scroll may fight it.
foreign import userScrolling :: Effect Boolean
-- | To-do #2271: a touch, a press or a key in the last 600 ms, or a scroll of his going on: only then does the chat leave its end.
foreign import userActed :: Effect Boolean
-- | To-do #1257: a long press (500 ms, a still finger) on an element with data-press="<note id>" gives the id. Passive
-- | listeners on the document, installed once (Init): no note carries a touch listener a scroll would wait on.
foreign import watchLongPress :: (Int -> Effect Unit) -> Effect Unit
-- | Story #323: every press, wheel turn or key on the page, from passive capture listeners (nothing is swallowed: the
-- | press still does what it was aimed at). "switch" for a press on the Hands-free switch itself (its click toggles),
-- | "tap" for anything else.
foreign import watchTouches :: (String -> Effect Unit) -> Effect Unit
-- | To-do #1290: after a scroll of the chat log, is it at its end (the board's answer before it given)? A pull up of
-- | more than 2 px leaves the end; within 40 px counts again only on the way down.
foreign import chatAtEnd :: Boolean -> Element -> Effect Boolean
-- | To-do #1338: a chat log marked data-follow="1" goes back to its end when its notes or its box change size (text
-- | size, a card, the window). To-do #2271: anywhere else the note he reads stays put on screen whatever lands late
-- | (pictures, history, a card, a header line). Once per element; called every tick and from toBottom for new ones.
foreign import watchChatEnd :: Effect Unit
-- | To-do #1338: did the last scroll chatAtEnd saw move the log up?
foreign import chatMovedUp :: Element -> Effect Boolean
-- | To-do #1290: a card's "Other…" field (its id) focused, it and the card's Send in view.
foreign import revealOther :: String -> Effect Unit

-- | An element's box on screen, in px.
type Box = { left :: Number, top :: Number, width :: Number, height :: Number }

foreign import pointerY :: Event -> Number
foreign import boundingRect :: Element -> Effect Box

-- | Keeps the chat box fitted to its text (the sizing rule is passed in: content height and cap to height). Once, at start.
foreign import growComposer :: (Number -> Number -> Number) -> Effect Unit
-- | A touch screen's own keyboard: no hover and a coarse pointer (an iPhone; an iPad with no trackpad). Read per key.
foreign import touchKeyboard :: Effect Boolean

-- | To-do #3072: on this device (Utils.Meta.deviceKind) the focus in a box brings a keyboard over half the screen: a
-- | touch screen with no hardware keyboard the app knows of.
foreign import fingerTyping :: String -> Effect Boolean

-- | His keyboard is up already: he was typing. `watchTyping` once, at the start.
foreign import isTyping :: Effect Boolean
foreign import watchTyping :: Effect Unit
foreign import onControl :: Event -> Boolean
foreign import pointerButton :: Event -> Int
foreign import pointerButtons :: Event -> Int
foreign import inLaneMenu :: Event -> Boolean
foreign import inReactBar :: Event -> Boolean
-- | Story #1798: the key went to a button or link the keyboard focused (:focus-visible), not one a click left focused.
foreign import keyboardFocused :: Event -> Boolean

-- | A Copy button's click: the text on the clipboard (navigator.clipboard, else a hidden textarea and execCommand for
-- | WKWebView pages that have no clipboard API), and the clicked .copy-btn marked data-copied for 1.5 s ("Copied").
foreign import copyText :: String -> Event -> Effect Unit

-- | To-do #2291: a tapback bar just opened, placed over its note (or under it) without moving the log.
foreign import placeReactBar :: String -> Effect Unit
