-- | Settings > Add-ons, the words (docs/add-ons.md): a size, an add-on's state line, each downloaded part's line, the
-- | buttons its state offers and their labels, the running job's line, and whether the page needs asking again soon
-- | (only while a job runs). The state itself is the bridge's (GET /v1/addons); nothing is decided here.
module Component.AddonsHelpers
  ( sizeText
  , Badge
  , badge
  , installed
  , sizeLine
  , detailLine
  , installNote
  , assetLine
  , Button
  , buttons
  , jobLine
  , jobPct
  , lastLine
  , valueText
  , addonsBusy
  , addonsDue
  ) where

import Prelude

import Bridge.Types.Addon (Addon, AddonAsset, AddonJob, AddonLast, AddonValue(..), AddonsPage)
import Data.Array (all, any, elem, filter, mapMaybe, null)
import Data.Int (round, toNumber)
import Data.Maybe (Maybe(..), maybe)
import Data.String (joinWith)
import Data.String.CodeUnits as SCU
import Data.String.Common (toLower)

-- | "3 GB", "1.2 GB", "16 GB", "550 MB", "1 KB": decimal units, as Finder shows them. The same words as the bridge's
-- | sizeWords (bridge/addon-jobs.mjs); tests/contract/addons.json holds the two together.
sizeText :: Number -> String
sizeText b
  | b >= 1.0e10 = show (round (b / 1.0e9)) <> " GB"
  | b >= 1.0e9 = let t = round (b / 1.0e8) in show (t / 10) <> (if t `mod` 10 == 0 then "" else "." <> show (t `mod` 10)) <> " GB"
  | b >= 1.0e6 = show (round (b / 1.0e6)) <> " MB"
  | otherwise = show (max (if b > 0.0 then 1 else 0) (round (b / 1.0e3))) <> " KB"

verb :: String -> String
verb = case _ of
  "install" -> "Installing"
  "update" -> "Updating"
  "uninstall" -> "Removing"
  "check" -> "Checking"
  other -> other

-- | An add-on's one state, as a word and a tone (to-do #838): the card's badge. The colour never stands alone.
type Badge = { word :: String, tone :: String }

badge :: Addon -> Badge
badge a = case a.state of
  "ready" -> { word: "On", tone: "ok" }
  "not-installed" -> { word: "Not installed", tone: "off" }
  "installing" -> { word: maybe "Working" (\j -> verb j.action) a.job, tone: "running" }
  "update" -> { word: "Update ready", tone: "warn" }
  "off" -> { word: "Off", tone: "off" }
  "error" -> { word: "Problem", tone: "bad" }
  other -> { word: other, tone: "off" } -- a state from a newer bridge, as it says it

-- | Whether its downloads are on the Mac: every part there (an add-on with no parts: unless it says not installed).
-- | An add-on that is switched off still says whether it is installed.
installed :: Addon -> Boolean
installed a = a.state /= "not-installed" && a.state /= "installing" && (null a.assets || all _.present a.assets)

-- | The fact under the name: nothing to contradict the badge. "Installed · 3.1 GB on your Mac"; nothing while it is not installed (the badge says that).
sizeLine :: Addon -> String
sizeLine a
  | a.state == "error" = "It could not be loaded."
  | a.state == "installing" = ""
  | installed a = "Installed" <> (if a.bytes > 0.0 then " · " <> sizeText a.bytes <> " on your Mac" else "")
  | a.state == "off" = "Not installed yet. Switch it on to install it."
  | otherwise = "" -- not installed: the badge says so

-- | Details' own line: where it comes from and its version.
detailLine :: Addon -> String
detailLine a = joinWith " · " (filter (_ /= "") [ if a.source == "builtin" then "Comes with Roundhouse" else "From a folder on your Mac", if a.version == "" then "" else "version " <> a.version ])

-- | Under Install: how much comes down, and where to.
installNote :: Addon -> String
installNote a = maybe "" (\d -> "Downloads about " <> sizeText d.bytes <> " to your Mac.") a.download

-- | One downloaded part: "downloaded, 2.3 GB", "not downloaded", and "kept in another folder" for a linked setup.
assetLine :: Boolean -> AddonAsset -> String
assetLine inst x =
  if not x.present then "Not downloaded"
  else (if inst then "Downloaded" else "Already on your Mac") <> (if x.bytes > 0.0 then ", " <> sizeText x.bytes else "") <> (if x.linked then " (kept in another folder)" else "")

type Button = { action :: String, label :: String, primary :: Boolean }

-- | The buttons, from the actions the bridge offers this caller: Install says its download size first.
buttons :: Addon -> Array Button
buttons a = mapMaybe one [ "install", "update", "check", "uninstall", "cancel" ]
  where
  one act =
    if not (elem act a.actions) then Nothing
    else Just case act of
      "install" -> { action: act, label: "Download and install", primary: true }
      "update" -> { action: act, label: "Update", primary: true }
      "check" -> { action: act, label: "Check it works", primary: false }
      "uninstall" -> { action: act, label: "Remove downloads", primary: false }
      _ -> { action: act, label: "Cancel", primary: false }

-- | The running job's words: "Installing: downloading the note model, 42%".
jobLine :: AddonJob -> String
jobLine j = verb j.action <> (if j.step == "" then "…" else ": " <> lowerFirst j.step <> maybe "" (\p -> ", " <> show (round (p * 100.0)) <> "%") j.pct)
  where
  lowerFirst s = toLower (SCU.take 1 s) <> SCU.drop 1 s

-- | The bar's fill, 0 to 100 (no number yet: a sliver, so the bar shows).
jobPct :: AddonJob -> Int
jobPct j = maybe 3 (\p -> max 3 (min 100 (round (p * 100.0)))) j.pct

-- | The last job's line when it did not end well: its error, or that it was cancelled. A good one says nothing.
lastLine :: AddonLast -> Maybe String
lastLine l = case l.status of
  "error" -> Just (verb l.action <> " failed: " <> maybe "no reason was given" identity l.error)
  "cancelled" -> Just (verb l.action <> " was cancelled.")
  _ -> Nothing

-- | A choice as the list shows it (a whole number without its ".0").
valueText :: AddonValue -> String
valueText = case _ of
  VBool b -> if b then "on" else "off"
  VNum n -> if toNumber (round n) == n then show (round n) else show n
  VStr s -> s

-- | A job runs: ask again every 2 s (and only then).
addonsBusy :: Maybe AddonsPage -> Boolean
addonsBusy = maybe false (\p -> any (\a -> a.state == "installing") p.addons)

addonsDue :: Maybe AddonsPage -> Maybe Number -> Number -> Boolean
addonsDue page at now = addonsBusy page && maybe true (\t -> now - t >= 2000.0) at
