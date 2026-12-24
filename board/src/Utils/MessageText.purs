-- | #527: the message box's rules (MessageText.js): plain Markdown to lines and pieces and back, and what Return,
-- | Backspace, a cut and "Make it a code block" do to it. Pure; Utils.MessageBox is the element that uses them.
module Utils.MessageText (Rules, rules, pieces) where

-- | The rules as one record of functions, for the element.
foreign import data Rules :: Type
foreign import rules :: Rules

-- | A text's looks by name, in order, each with the words it covers (the tests hold them against Utils.Markdown).
foreign import pieces :: String -> Array { look :: String, text :: String }
