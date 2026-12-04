import React, { useState, useEffect } from "react";
import { supabase, supabaseAux, ADMIN_USER_ID } from "./supabaseClient";
import { LogOut, Plus, X, Calendar } from "lucide-react";

function addMonths(dateStr, n) {
  const d = dateStr ? new Date(dateStr) : new Date();
  d.setMonth(d.getMonth() + n);
  return d.toISOString().slice(0, 10);
}
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

const fieldStyle = { background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 8, padding: "11px 12px", color: "var(--text)", fontSize: 15, outline: "none", boxSizing: "border-box", width: "100%" };

export default function AdminPanel({ onLogout, onOpenCalendar }) {
  const [companies, setCompanies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);

  const load = async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("companies")
      .select("*")
      .neq("user_id", ADMIN_USER_ID)
      .order("created_at", { ascending: true });
    if (!error) setCompanies(data || []);
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const toggleActive = async (row) => {
    await supabase.from("companies").update({ is_active: !row.is_active }).eq("id", row.id);
    load();
  };

  const confirmPayment = async (row) => {
    const next = addMonths(row.next_due_date || todayStr(), 1);
    await supabase.from("companies").update({ next_due_date: next }).eq("id", row.id);
    load();
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif", color: "var(--text)" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px 16px 60px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 18 }}>
          <div style={{ fontSize: 19, fontWeight: 800, color: "var(--accentText)" }}>管理画面</div>
          <button onClick={onLogout} style={{ background: "none", border: "none", color: "var(--text3)", cursor: "pointer", display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
            <LogOut size={14} /> ログアウト
          </button>
        </div>

        <button
          onClick={() => setShowForm(true)}
          style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 12, padding: "12px 0", color: "#1C1F26", fontWeight: 800, fontSize: 14, cursor: "pointer", marginBottom: 10 }}
        >
          <Plus size={16} /> 新しい会社を登録する
        </button>

        {onOpenCalendar && (
          <button
            onClick={onOpenCalendar}
            style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: "11px 0", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer", marginBottom: 20 }}
          >
            <Calendar size={14} /> 自分のカレンダー画面を見る
          </button>
        )}

        {loading && <div style={{ color: "var(--text3)", fontSize: 13 }}>読み込み中…</div>}

        {!loading && companies.length === 0 && (
          <div style={{ color: "var(--text3)", fontSize: 13 }}>まだ登録された会社がありません。</div>
        )}

        {companies.map((c) => {
          const overdue = !!(c.next_due_date && c.next_due_date < todayStr());
          return (
            <div key={c.id} style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 14, padding: "14px 16px", marginBottom: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{c.company_name}</div>
                  <div style={{ fontSize: 12, color: "var(--text3)", marginTop: 2 }}>{c.email}</div>
                </div>
                <span
                  style={{
                    fontSize: 11, fontWeight: 800, padding: "3px 9px", borderRadius: 20,
                    background: c.is_active ? "rgba(90,200,120,0.15)" : "rgba(255,107,107,0.15)",
                    color: c.is_active ? "var(--green)" : "var(--red)",
                  }}
                >
                  {c.is_active ? "利用中" : "停止中"}
                </span>
              </div>

              <div style={{ fontSize: 12, color: overdue ? "var(--red)" : "var(--text3)", marginTop: 10 }}>
                次回請求日: {c.next_due_date || "未設定"}{overdue ? "（期限超過）" : ""}
              </div>

              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button
                  onClick={() => confirmPayment(c)}
                  style={{ flex: 1, background: "var(--card2)", border: "none", borderRadius: 10, padding: "9px 0", color: "var(--text)", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
                >
                  入金確認（次回へ進める）
                </button>
                <button
                  onClick={() => toggleActive(c)}
                  style={{
                    flex: 1, border: "none", borderRadius: 10, padding: "9px 0", fontSize: 12, fontWeight: 700, cursor: "pointer",
                    background: c.is_active ? "#3A2630" : "var(--greenBg)",
                    color: c.is_active ? "var(--red)" : "var(--green)",
                  }}
                >
                  {c.is_active ? "利用を止める" : "利用を再開する"}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {showForm && (
        <NewCompanyModal
          onClose={() => setShowForm(false)}
          onCreated={() => {
            setShowForm(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function NewCompanyModal({ onClose, onCreated }) {
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [dueDate, setDueDate] = useState(addMonths(todayStr(), 2));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!companyName || !email || !password) return;
    setSubmitting(true);
    setError("");

    const { data, error: signUpError } = await supabaseAux.auth.signUp({ email: email.trim(), password });
    if (signUpError || !data.user) {
      setSubmitting(false);
      setError(signUpError ? signUpError.message : "作成に失敗しました。");
      return;
    }

    const { error: insertError } = await supabase.from("companies").insert({
      user_id: data.user.id,
      company_name: companyName,
      email: email.trim(),
      is_active: true,
      next_due_date: dueDate,
    });

    setSubmitting(false);
    if (insertError) {
      setError("ログインは作成できましたが、登録情報の保存に失敗しました：" + insertError.message);
      return;
    }
    onCreated();
  };

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "flex-end", justifyContent: "center", zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 480, background: "var(--card)", borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: "22px 18px 30px", position: "relative" }}>
        <button onClick={onClose} style={{ position: "absolute", top: 14, right: 14, background: "none", border: "none", cursor: "pointer" }}>
          <X size={18} color="var(--text3)" />
        </button>
        <div style={{ color: "var(--text)", fontSize: 16, fontWeight: 800, marginBottom: 16 }}>新しい会社を登録</div>
        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <input placeholder="会社名・屋号" value={companyName} onChange={(e) => setCompanyName(e.target.value)} style={fieldStyle} />
          <input type="email" autoComplete="off" placeholder="ログイン用メールアドレス" value={email} onChange={(e) => setEmail(e.target.value)} style={fieldStyle} />
          <input type="text" autoComplete="off" placeholder="ログイン用パスワード" value={password} onChange={(e) => setPassword(e.target.value)} style={fieldStyle} />
          <label style={{ color: "var(--text3)", fontSize: 11 }}>初回請求日（2ヶ月後を初期値にしています。無料期間に合わせて変更可）</label>
          <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} style={fieldStyle} />
          {error && <div style={{ color: "var(--red)", fontSize: 12 }}>{error}</div>}
          <button
            type="submit" disabled={submitting}
            style={{ marginTop: 8, background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 10, padding: "12px 0", color: "#1C1F26", fontWeight: 800, fontSize: 14, cursor: submitting ? "default" : "pointer", opacity: submitting ? 0.7 : 1 }}
          >
            {submitting ? "作成中…" : "登録する"}
          </button>
        </form>
      </div>
    </div>
  );
}
