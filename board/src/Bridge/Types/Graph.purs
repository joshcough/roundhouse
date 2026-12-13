-- | GET /v1/todos/graph (bridge/todos.mjs todosGraph), decoded as the app's TodoGraph.swift does: tolerant, a missing
-- | field takes its default.
module Bridge.Types.Graph where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Maybe (Maybe(..), isJust)
import Utils.Json (arr, boolOr, int, intOr, many, obj, str, strOr)

type Node =
  { id :: String
  , type :: String
  , todo :: Maybe Int
  , kind :: Maybe String
  , title :: Maybe String
  , status :: Maybe String
  , order :: Maybe Int
  , agent :: Maybe String
  , change :: Maybe String
  , label :: Maybe String
  , problem :: Maybe String
  , unseen :: Boolean -- a done to-do not yet seen (Catch up)
  }

type Edge = { from :: String, to :: String, done :: Boolean, problem :: Boolean }

type Graph = { last :: Int, days :: Int, nodes :: Array Node, edges :: Array Edge }

decodeNode :: Json -> Maybe Node
decodeNode j = do
  o <- obj j
  id <- str o "id"
  pure
    { id
    , type: strOr "todo" o "type"
    , todo: int o "todo"
    , kind: str o "kind"
    , title: str o "title"
    , status: str o "status"
    , order: case int o "order" of
        Just n | n > 0 -> Just n
        _ -> Nothing
    , agent: str o "agent"
    , change: str o "change"
    , label: str o "label"
    , problem: str o "problem"
    , unseen: boolOr false o "unseen"
    }

decodeEdge :: Json -> Maybe Edge
decodeEdge j = do
  o <- obj j
  from <- str o "from"
  to <- str o "to"
  pure { from, to, done: boolOr false o "done", problem: isJust (str o "problem") }

decodeGraph :: Json -> Maybe Graph
decodeGraph j = do
  o <- obj j
  pure { last: intOr 0 o "last", days: intOr 7 o "days", nodes: (many decodeNode (arr o "nodes")).items, edges: (many decodeEdge (arr o "edges")).items }

isTodo :: Node -> Boolean
isTodo n = n.type == "todo" && isJust n.todo

isBlocked :: Node -> Boolean
isBlocked n = isTodo n && n.status == Just "blocked"

isDone :: Node -> Boolean
isDone n = isTodo n && n.status == Just "done"
