import { createClient } from "@supabase/supabase-js";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** One browser client for the whole room page (game refresh pings, chat and voice signalling). Null without Supabase config. */
export const sb = URL && ANON ? createClient(URL, ANON) : null;
