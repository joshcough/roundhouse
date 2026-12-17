-- | To-do #1338: the chat log's 1 s redraw drew every note again (Markdown and all: about 85 ms with 340 notes). Each
-- | note is now drawn through Halogen.HTML.lazy, which skips a part whose argument is the same object as last time; `keep`
-- | hands back last time's object for a key while the new one is equal to it, so an unchanged note is not drawn again.
module Utils.Memo (keep, keepOn) where

import Prelude (Unit)

-- | The value last kept under `key` when `same` says it equals `v`; else `v`, kept from now on.
foreign import keep :: forall a. (a -> a -> Boolean) -> String -> a -> a

-- | What `make` gives, worked out again only when the `sig` kept under `key` changed (a note's references, cut from its
-- | words once rather than every second).
foreign import keepOn :: forall a. String -> String -> (Unit -> a) -> a
