export const firebaseConfig = {
  apiKey: "AIzaSyDBgEBuLY4e2IC-W9X47ew5rfyAyJ4ssdo",
  authDomain: "draft-13f6c.firebaseapp.com",
  projectId: "draft-13f6c",
  storageBucket: "draft-13f6c.firebasestorage.app",
  messagingSenderId: "871818795003",
  appId: "1:871818795003:web:c805c0caadc25b899f9d5e"
};

export const LEAGUE_DOC_PATH = ["draft", "limitless_s1"];
export const ADMIN_UID = "QWSSPlbFlYhxSzd4Y3yspejZzrd2";
export const ADMIN_EMAIL = "villa@draft.com";
export const PLAYER_EMAIL_DOMAIN = "player.limitlessdraft.com";

export const STORAGE_KEY = "limitless_draft_league_fb_v5";
export const SESSION_KEY = "limitless_draft_session_v1";

export const MAX_PLAYERS = 32;
export const TOTAL_WEEKS = 7;
export const BUDGET = 100;
export const MAX_PICK_MONS = 10;
export const MIN_TRADE_MONS = 8;
export const MAX_PLAYER_TRADES = 3;
export const ROSTER_SLOTS = 12;
export const FIRST_PICK_MS = 6 * 3600 * 1000; // 6 hours
export const LATER_PICK_MS = 2 * 3600 * 1000; // 2 hours

// Webhook URLs are stored in Firestore (draft/limitless_s1: webhookPoolA / webhookPoolB)
// so they are never exposed or auto-deleted in the public GitHub repository.
export const DISCORD_WEBHOOK_POOL_1 = "";
export const DISCORD_WEBHOOK_POOL_2 = "";
