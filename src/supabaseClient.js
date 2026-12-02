import { createClient } from "@supabase/supabase-js";

const supabaseUrl = "https://rowqfnkhpidsquutnzfq.supabase.co";
const supabaseAnonKey = "sb_publishable_07VCeWBDoc5lBVsSeStuOg_4OXxF9zy";

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

// 管理画面から新しい会社のアカウントを作る時だけ使う、別枠のクライアント。
// 同じクライアントでsignUpすると、ログイン中の管理者自身のセッションが
// 新しく作った会社のセッションに置き換わってしまうため、保存先を分けて影響を防いでいる。
export const supabaseAux = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: false, autoRefreshToken: false, storageKey: "sb-genbako-admin-aux" },
});

// トム専用の管理者アカウントのユーザーID。このIDでログインすると管理画面が開く。
export const ADMIN_USER_ID = "0c858758-13b8-4fa8-a186-b54a5dcd18f3";

// 管理者のメールアドレス。ログイン画面でこのメアドが入力された場合だけ、
// パスワードではなくメールに届く確認コード(OTP)でのログインに切り替える。
export const ADMIN_EMAIL = "tomtom20051106@icloud.com";
