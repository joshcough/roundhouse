-- | GET /v1/processes (bridge/processes.mjs, story #569): the tests, builds, servers and simulators our scripts started,
-- | whose job each one is, and what waits in line. Plain records: Component.ProcessesList words them. An entry this board
-- | cannot read is left out.
module Bridge.Types.Process
  ( Process
  , ProcessJob
  , Processes
  , decodeProcesses
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (head, mapMaybe)
import Data.Maybe (Maybe, fromMaybe)
import Utils.Json (arr, boolOr, field, int, ints, num, obj, str, strOr)

-- | `main`: the main session's own (it has no row); then id and label are empty.
type ProcessJob = { id :: String, label :: String, main :: Boolean, finished :: Boolean, finishedAt :: Maybe Number, story :: Maybe String, todo :: Maybe Int }

type Process =
  { id :: String
  , known :: Boolean -- it has a record: it can be stopped from here
  , kind :: String -- test | server | simulator
  , state :: String -- running | waiting | left (its test ended, this is what stayed)
  , cmd :: String
  , name :: String -- a simulator's own name, when that is known
  , place :: Maybe Int
  , askedAt :: Maybe Number
  , startedAt :: Maybe Number
  , outAt :: Maybe Number -- its output last grew
  , cpuAt :: Maybe Number -- it last used the processor, as the cleanup watcher measures it
  , last :: String -- the last line of its output, when that is known
  , quietSince :: Maybe Number
  , quiet :: Boolean
  , parent :: Maybe String
  , job :: Maybe ProcessJob
  , sure :: String -- sure | likely | ""
  , stopAt :: Maybe Number -- when the cleanup may stop it (its job is finished)
  }

-- | cleans: the cleanup watcher is on and stops what is left over (so a row may say that it goes by itself).
type Processes = { at :: Number, cleans :: Boolean, list :: Array Process }

decodeProcesses :: Json -> Maybe Processes
decodeProcesses j = do
  o <- obj j
  at <- num o "at"
  pure { at, cleans: boolOr false o "cleans", list: mapMaybe one (arr o "processes") }
  where
  one x = do
    o <- obj x
    id <- str o "id"
    pure
      { id
      , known: boolOr false o "known"
      , kind: strOr "test" o "kind"
      , state: strOr "running" o "state"
      , cmd: strOr "" o "cmd"
      , name: strOr "" o "name"
      , place: int o "place"
      , askedAt: num o "askedAt"
      , startedAt: num o "startedAt"
      , outAt: num o "outAt"
      , cpuAt: num o "cpuAt"
      , last: strOr "" o "last"
      , quietSince: num o "quietSince"
      , quiet: boolOr false o "quiet"
      , parent: str o "parent"
      , job: field o "job" >>= obj <#> \k ->
          { id: strOr "" k "id", label: strOr "" k "label", main: boolOr false k "main", finished: boolOr false k "finished", finishedAt: num k "finishedAt", story: str k "story", todo: head (fromMaybe [] (pure (ints k "todos"))) }
      , sure: strOr "" o "sure"
      , stopAt: num o "stopAt"
      }
