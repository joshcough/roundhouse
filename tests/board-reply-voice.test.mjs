// tests/board-reply-voice.test.mjs: to-do #3096. A microphone beside every Reply sets the reply and starts Speak in one tap.
// It is drawn beside each Reply and board.css shows it only while the page has the class voice-reply (an iPhone or iPad with
// speech). What a tap does is ChatHelpers.voicePlan (board/test/Test/NativeChatSpec.purs); the real page is ReplyAndCardsUITests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const css = read("board/static/board.css").replace(/\/\*[\s\S]*?\*\//g, "");

test("nowhere but where the app listens: hidden, whatever else styles it, without the class", () => {
  assert.match(css, /html:not\(\.voice-reply\) \.voice-btn \{ display: none !important; \}/);
  assert.match(read("board/src/Component/Board.purs"), /when \(voiceOffered \{ speak: s0\.native && f\.dictation, kind \}\) \(liftEffect Native\.showVoiceReply\)/);
});

test("44 px under a finger, in a bubble too, where a rule for the mouse's 18 px would win", () => {
  assert.match(css, /@media \(pointer: coarse\) \{\s*\.voice-btn, \.bubble \.voice-btn \{ min-width: 44px; min-height: 44px; \}/);
});

test("every Reply on a message, a note or a row has its microphone", () => {
  for (const [file, replies] of [["ChatPanel", 1], ["RowActions", 1], ["AgentsPanel", 3], ["PlanList", 1]]) {
    const src = read(`board/src/Component/${file}.purs`);
    assert.equal((src.match(/HE\.onClick \\_ -> ReplyTo /g) || []).length, replies, `${file}: its Replies`);
    assert.equal((src.match(/\bvoice(Btn|Row) [([t]/g) || []).length, replies, `${file}: a microphone for each`);
  }
});
