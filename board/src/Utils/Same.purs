-- | To-do #3125: "did anything change?" without reading what did. Halogen draws the whole board again after every state
-- | that is not the very one before, so a step that changes nothing must hand back the state it was given.
module Utils.Same (same, sameFields, settled, alike, steady, counted) where

-- | The very same value (never a deep look: false only means "maybe different").
foreign import same :: forall a. a -> a -> Boolean

-- | Two records whose every field is the very same value.
foreign import sameFields :: forall r. Record r -> Record r -> Boolean

-- | A change to a record that gives back the record itself when no field changed: `H.modify_ (settled \st -> ...)` draws
-- | nothing then.
settled :: forall r. (Record r -> Record r) -> Record r -> Record r
settled f old = let new = f old in if sameFields old new then old else new

-- | Two plain values (what an answer of the bridge was read into) that say the same, looked at all the way down. A
-- | function inside counts as the same only when it is the very same one.
foreign import alike :: forall a. a -> a -> Boolean

-- | To-do #3954: the value held until now while the new one says the same, so an answer read again every round is no
-- | change to draw.
steady :: forall a. a -> a -> a
steady old new = if alike old new then old else new

-- | A drawing step that counts how often it ran (window.boardDraws.<name>): what tests/board-idle.test.mjs and
-- | board/tools/battery.mjs read. It draws what the step draws.
foreign import counted :: forall a b. String -> (a -> b) -> a -> b
