-- | The Work-card grouping rule lives twice: ticketIn here and bridge/cards.mjs cardOf. Both run the cases in
-- | tests/fixtures/work-cards.json (tests/card-contract.test.mjs is the bridge's side); a drift fails one of them.
module Test.CardContractSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.AgentsHelpers (jiraKnown, ticketIn)
import Data.Argonaut.Core (Json, toArray, toObject, toString)
import Data.Array (find, length, snoc)
import Data.Foldable (foldl, for_)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Traversable (traverse)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

type Group = { card :: String, agents :: Array String }

-- | The cards of the agents in list order: each card with its agents, a row on no ticket its own "agent:<id>".
groupsOf :: Boolean -> Array Agent -> Array Todo -> Array Group
groupsOf jira as ts = foldl add [] as
  where
  add acc a = do
    let key = maybe' ("agent:" <> a.id) (ticketIn jira as ts a)
    case find (\g -> g.card == key) acc of
      Just _ -> map (\g -> if g.card == key then g { agents = snoc g.agents a.id } else g) acc
      Nothing -> snoc acc { card: key, agents: [ a.id ] }
  maybe' d m = case m of
    Just t -> t.key
    Nothing -> d

group :: Json -> Maybe Group
group j = do
  o <- toObject j
  card <- O.lookup "card" o >>= toString
  ids <- O.lookup "agents" o >>= toArray >>= traverse toString
  pure { card, agents: ids }

spec :: Spec Unit
spec = describe "Work cards: the shared fixture (tests/fixtures/work-cards.json), as bridge/cards.mjs groups them" do
  it "every case groups its agents as the fixture says" do
    t <- liftEffect (readTextFile UTF8 "../tests/fixtures/work-cards.json")
    case parse t >>= toObject >>= O.lookup "cases" >>= toArray of
      Nothing -> fail "the fixture is not JSON"
      Just cases -> do
        (length cases >= 8) `shouldEqual` true
        for_ cases \c -> case toObject c of
          Nothing -> fail "a case is not an object"
          Just o -> do
            let
              name = fromMaybe "?" (O.lookup "name" o >>= toString)
              list k = fromMaybe [] (O.lookup k o >>= toArray)
              host = O.lookup "host" o >>= toString
            case traverse decodeAgent (list "agents"), traverse decodeTodo (list "todos"), traverse group (list "groups") of
              Just as, Just ts, Just want -> { name, got: groupsOf (jiraKnown host ts) as ts } `shouldEqual` { name, got: want }
              _, _, _ -> fail (name <> ": the case does not decode")
