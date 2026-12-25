-- | To-do #3125: "did anything change?" without reading what did. Halogen draws the whole board again after every state
-- | that is not the very one before, so a step that changes nothing must hand back the state it was given.
module Utils.Same (same, sameFields, settled) where

-- | The very same value (never a deep look: false only means "maybe different").
foreign import same :: forall a. a -> a -> Boolean

-- | Two records whose every field is the very same value.
foreign import sameFields :: forall r. Record r -> Record r -> Boolean

-- | A change to a record that gives back the record itself when no field changed: `H.modify_ (settled \st -> ...)` draws
-- | nothing then.
settled :: forall r. (Record r -> Record r) -> Record r -> Record r
settled f old = let new = f old in if sameFields old new then old else new
