-- | The words of a message he sent, in its bubble (story #527): bold, italics, code, code blocks and lists as the message
-- | box showed them while he typed (Utils.MessageText.sent, the box's own rules). Every string is a text node (HH.text),
-- | never HTML. The marks stay in the page, too small to see and out of a screen reader's way, so what he selects and
-- | copies is the text he typed. JSON folds (Utils.DataFold) and web addresses open as they do anywhere in the chat.
module Component.OwnWords (ownWords) where

import Prelude

import CSS.Class (cls)
import Component.Action (Action)
import Component.ChatHelpers (pieces)
import Component.ChatHelpers as CH
import Component.Markdown as Markdown
import Halogen.HTML as HH
import Halogen.HTML.Properties as HP
import Utils.DataFold (segments)
import Utils.DataFold as DataFold
import Utils.Links as Links
import Utils.MessageText (Node(..), Row(..), sent)

ownWords :: forall w. String -> HH.HTML w Action
ownWords s = HH.div [ cls [ "text", "own" ] ] (segments s >>= \sg -> case sg of
  DataFold.Words w -> sent w >>= row
  DataFold.Data d -> [ Markdown.dataBlock d ])

row :: forall w. Row -> Array (HH.HTML w Action)
row = case _ of
  Words xs -> xs >>= node
  Lines ls ->
    [ HH.div [ role "list" ]
        ( ls <#> \l ->
            HH.div ([ role "listitem", cls [ if l.bullet then "bullet" else "number" ] ] <> (if l.nest > 0 then [ attr "data-nest" (show l.nest) ] else []))
              ([ if l.bullet then mark l.mark else HH.span [ cls [ "num" ] ] [ HH.text l.mark ] ] <> (l.words >>= node) <> [ HH.text l.end ])
        )
    ]
  Block b ->
    [ HH.div [ cls [ "own-block" ] ]
        [ HH.div [ cls [ "mk" ], hidden ] [ HH.text b.open ]
        , HH.div [ cls [ "md" ] ] [ Markdown.codeBox b.info b.body (links (b.body <> "\n")) ] -- (its last line end is copied, and not drawn as a line)
        , HH.div [ cls [ "mk" ], hidden ] [ HH.text (b.close <> b.end) ]
        ]
    ]

node :: forall w i. Node -> Array (HH.HTML w i)
node = case _ of
  Text t -> links t
  Look k m xs ->
    let
      el = case k of
        "strong" -> HH.strong
        "em" -> HH.em
        _ -> HH.code
    in
      [ el [ cls [ "fmt", k ] ] ([ mark m ] <> (xs >>= node) <> [ mark m ]) ]

links :: forall w i. String -> Array (HH.HTML w i)
links t = pieces t <#> case _ of
  CH.Text x -> HH.text x
  CH.Link u -> HH.a [ HP.href (Links.href u), HP.target "_blank", HP.rel "noopener noreferrer" ] [ HH.text u ]

-- | A mark as typed: copied, not seen.
mark :: forall w i. String -> HH.HTML w i
mark m = HH.span [ cls [ "mk" ], hidden ] [ HH.text m ]

hidden :: forall r i. HP.IProp r i
hidden = attr "aria-hidden" "true"

role :: forall r i. String -> HP.IProp r i
role = attr "role"

attr :: forall r i. String -> String -> HP.IProp r i
attr n = HP.attr (HH.AttrName n)
