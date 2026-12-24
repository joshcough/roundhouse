-- | The proof in a chat note or a to-do ("Proved by: …", commits, paths, which worker said it) is drawn folded under a
-- | small "Details", closed (Component.Markdown.detailsFold). What stays in sight and what folds: views/details.mjs, by FFI.
module Utils.Details
  ( Fold
  , foldNote
  , foldTodo
  ) where

-- | shown and details together are the whole text; details is "" when nothing folds.
type Fold = { shown :: String, details :: String }

foreign import foldNote :: String -> Fold
foreign import foldTodo :: String -> Fold
