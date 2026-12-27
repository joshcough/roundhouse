-- | Draws Utils.Markdown's tree as Halogen elements: every string a text node (HH.text), never HTML, never a style
-- | attribute; a link only for a web address (Utils.Links), in a new tab with rel noopener noreferrer. A ```draft fence (a message
-- | for him to pass on) is a card headed "To <who>" or "Draft to send"; it and every code block have a Copy button
-- | that copies exactly the fence's lines (Utils.Markdown.copyText).
module Component.Markdown
  ( render
  , renderRefs
  , dataBlock
  , codeBox
  , detailsFold
  ) where

import Prelude

import CSS.Class (cls)
import Component.Action (Action(..))
import Component.Refs (RefCtx, refsHtml)
import Data.Array (null)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (trim) as S
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.DataFold (Seg(..), segments)
import Utils.Markdown (Block(..), Inline(..), Item(..), copyText, parse)
import Web.UIEvent.MouseEvent as ME

render :: forall w. String -> HH.HTML w Action
render s = HH.div [ cls [ "md" ] ] (segments s >>= \sg -> case sg of
  Words w -> map block (parse w)
  Data d -> [ dataBlock d ])

-- | The proof under a note or a to-do (Utils.Details): a small "Details", closed until he opens it.
detailsFold :: forall w i. String -> Array (HH.HTML w i) -> HH.HTML w i
detailsFold tid body =
  HH.details [ cls [ "proof-fold" ], testAttr tid ]
    [ HH.summary [ cls [ "proof-fold-sum" ], testAttr (tid <> ".summary") ] [ HH.span [ cls [ "proof-fold-word" ] ] [ HH.text "Details" ] ]
    , HH.div [ cls [ "proof-fold-body" ], testAttr (tid <> ".body") ] body
    ]

-- | A JSON object or array in a message: folded, labelled "data" with its first keys; opened, the pretty-printed JSON.
dataBlock :: forall w i. { summary :: String, pretty :: String } -> HH.HTML w i
dataBlock d =
  HH.details [ cls [ "md-data" ], testAttr "md.data" ]
    [ HH.summary [ cls [ "md-data-sum" ], testAttr "md.data.summary" ] [ HH.text d.summary ]
    , HH.pre [ testAttr "md.data.body" ] [ HH.code_ [ HH.text d.pretty ] ]
    ]

block :: forall w. Block -> HH.HTML w Action
block b = case b of
  -- a copy block only when there is a message to pass on
  Draft _ body | S.trim body == "" -> HH.text ""
  Draft who body ->
    let
      title = maybe' "Draft to send" ("To " <> _) who
    in
      HH.div [ cls [ "md-draft" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") title, testAttr "md.draft" ]
        [ HH.div [ cls [ "md-draft-head" ] ] [ HH.span [ cls [ "md-draft-title" ] ] [ HH.text title ], copyBtn b ("Copy the draft" <> maybe' "" (" to " <> _) who) ]
        , HH.div [ cls [ "md-draft-body" ], testAttr "md.draft.body" ] [ HH.text body ]
        ]
  CodeBlock c -> codeBox "" c [ HH.text c ]
  _ -> plain b
  where
  maybe' d f = case _ of
    Just x -> f x
    Nothing -> d

-- | A code block with its Copy button; `info` is the language named on its fence (his own messages show it, as the box does).
codeBox :: forall w. String -> String -> Array (HH.HTML w Action) -> HH.HTML w Action
codeBox info c drawn = HH.div [ cls [ "md-code" ] ]
  [ copyBtn (CodeBlock c) "Copy the code", HH.pre (if info == "" then [] else [ HP.attr (HH.AttrName "data-info") info ]) [ HH.code_ drawn ] ]

-- | Copy: the block's exact text (Utils.Markdown.copyText); "Copied" (or, where the page may not copy, "Select and
-- | copy") shows for 1.5 s by CSS on the button's data-copied, set by Utils.Dom.copyText.
copyBtn :: forall w. Block -> String -> HH.HTML w Action
copyBtn b label =
    HH.button
      [ cls [ "copy-btn" ]
      , HP.type_ HP.ButtonButton
      , HP.title label
      , HP.attr (HH.AttrName "aria-label") label
      , HE.onClick \e -> CopyText (fromMaybe "" (copyText b)) (ME.toEvent e)
      , testAttr "md.copy"
      ]
      [ HH.span [ cls [ "copy-label" ] ] [ HH.text "Copy" ], HH.span [ cls [ "copy-done" ], HP.attr (HH.AttrName "aria-live") "polite" ] [ HH.text "Copied" ], HH.span [ cls [ "copy-fail" ] ] [ HH.text "Select and copy" ] ]

testAttr :: forall r i. String -> HP.IProp r i
testAttr = HP.attr (HH.AttrName "data-testid")

plain :: forall w i. Block -> HH.HTML w i
plain = case _ of
  Para xs -> HH.p_ (map inline xs)
  Heading n xs -> HH.div [ cls [ "md-h", "md-h" <> show n ], HP.attr (HH.AttrName "role") "heading", HP.attr (HH.AttrName "aria-level") (show n) ] (map inline xs)
  CodeBlock c -> HH.pre_ [ HH.code_ [ HH.text c ] ]
  Draft _ body -> HH.p_ [ HH.text body ]
  Bullets items -> HH.ul_ (map (HH.li_ <<< map inline) items)
  Numbered items -> HH.ol_ (map (HH.li_ <<< map inline) items)
  Nest items -> nest (map inline) items
  Quote xs -> HH.blockquote_ (map inline xs)
  Rule -> HH.hr_

inline :: forall w i. Inline -> HH.HTML w i
inline = case _ of
  Plain t -> HH.text t
  Code t -> HH.code_ [ HH.text t ]
  Strong xs -> HH.strong_ (map inline xs)
  Em xs -> HH.em_ (map inline xs)
  Link u xs -> HH.a [ HP.href u, HP.target "_blank", HP.rel "noopener noreferrer" ] (map inline xs)
  Break -> HH.br_

-- | The same, with `#58` and `!69` in the plain text as links (Component.Refs). Code, code blocks and a link's own text
-- | never carry one (a URL is already a link).
renderRefs :: forall w. RefCtx -> String -> HH.HTML w Action
renderRefs ctx s = HH.div [ cls [ "md" ] ] (segments s >>= \sg -> case sg of
  Words w -> map blockR (parse w)
  Data d -> [ dataBlock d ])
  where
  blockR = case _ of
    Para xs -> HH.p_ (inl xs)
    Heading n xs -> HH.div [ cls [ "md-h", "md-h" <> show n ], HP.attr (HH.AttrName "role") "heading", HP.attr (HH.AttrName "aria-level") (show n) ] (inl xs)
    Bullets items -> HH.ul_ (map (HH.li_ <<< inl) items)
    Numbered items -> HH.ol_ (map (HH.li_ <<< inl) items)
    Nest items -> nest inl items
    Quote xs -> HH.blockquote_ (inl xs)
    b -> block b
  inl xs = xs >>= inlineR
  inlineR = case _ of
    Plain t -> refsHtml ctx t
    Strong xs -> [ HH.strong_ (inl xs) ]
    Em xs -> [ HH.em_ (inl xs) ]
    x -> [ inline x ]

nest :: forall w i. (Array Inline -> Array (HH.HTML w i)) -> Array Item -> HH.HTML w i
nest f items = HH.ul_ (map (\(Item xs kids) -> HH.li_ (f xs <> (if null kids then [] else [ nest f kids ]))) items)
