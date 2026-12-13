// The one place that names the person using Roundhouse. ROUNDHOUSE_USER_NAME sets it ("Sam"); without it the strings read
// "you" where the board or an app talks to the user, and "the user" where the AI reads about them.
const set = String(process.env.ROUNDHOUSE_USER_NAME || "").trim();

export const USER_NAME = set || "you";      // shown to the user: "closed by you", "set by you"
export const USER_REF = set || "the user";  // read by the AI: "the user allowed this"
export const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
