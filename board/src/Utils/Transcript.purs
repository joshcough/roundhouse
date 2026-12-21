-- | Story #152: Save transcript (Utils/Transcript.js has the how). `mark` is where this device's last save ended (per
-- | bridge: Utils.Kept's key), `markSet` moves it once the file was handed over, `handOver` shares or downloads it.
module Utils.Transcript
  ( Mark
  , mark
  , markSet
  , markLine
  , fileName
  , tz
  , markdown
  , handOver
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)

-- | after: the cursor the bridge gave for the last row saved ("": never saved here); at: when; count: how many rows.
type Mark = { after :: String, at :: Number, count :: Int }

foreign import markImpl :: String -> Effect Mark
foreign import markSetImpl :: String -> Mark -> Effect Unit
foreign import markLineImpl :: Mark -> Number -> String
foreign import fileNameImpl :: Number -> String
foreign import tzImpl :: Effect Int
foreign import markdownImpl :: Json -> Int -> Number -> Boolean -> String
foreign import handOverImpl :: String -> String -> EffectFnAff String

mark :: String -> Effect Mark
mark = markImpl

markSet :: String -> Mark -> Effect Unit
markSet = markSetImpl

-- | The line under the button: when this device last saved (now: the time to word it against).
markLine :: Mark -> Number -> String
markLine = markLineImpl

fileName :: Number -> String
fileName = fileNameImpl

-- | This device's zone, minutes east of UTC (the file's times are in it).
tz :: Effect Int
tz = tzImpl

-- | The file's Markdown from the rows GET /v1/board/transcript?rows=1 served (views/transcript.mjs): rows, this device's zone, now,
-- | and whether it goes on from an earlier save.
markdown :: Json -> Int -> Number -> Boolean -> String
markdown = markdownImpl

-- | The file to the app's share sheet, the browser's, or a download: "shared" | "downloaded" | "cancelled" | "failed".
handOver :: String -> String -> Aff String
handOver name text = fromEffectFnAff (handOverImpl name text)
