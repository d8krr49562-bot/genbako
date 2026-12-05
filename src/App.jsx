import React, { useState, useEffect, useMemo, useRef } from "react";
import { jsPDF } from "jspdf";
import { Plus, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, X, Check, FileText, Pencil, Loader2, Trash2, Zap, Search, Settings, LogOut, Eye, EyeOff, CalendarPlus, WifiOff } from "lucide-react";
import { supabase, ADMIN_USER_ID } from "./supabaseClient";
import AdminPanel from "./AdminPanel";

const yen = (n) => `¥${Math.round(Number(n || 0)).toLocaleString()}`;
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const monthKey = (y, m) => `${y}-${pad(m)}`;
const todayObj = new Date();
// カレンダーのマス用の短い金額表示(25000 → 2.5万、87100 → 8.7万、1234567 → 123万)
const shortYen = (n) => {
  const v = Math.round(Number(n || 0));
  if (v >= 1000000) return `${Math.round(v / 10000)}万`;
  if (v >= 10000) return `${(Math.round(v / 1000) / 10).toString()}万`;
  return v.toLocaleString();
};

const STORAGE_KEY = "invoice-app-data-v2";
const APP_VERSION = "Ver 3.47";

// ---------- 画面の色(ダーク/ライト) ----------
const THEME_KEY = "genbacho-theme"; // "dark" | "light" | "auto"(端末に合わせる)
const THEME_CSS = `
:root, :root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #1C1F26; --card: #242832; --card2: #2E333F; --cellData: #2E3A2E; --line: #333846; --chip: #3A3F4A;
  --text: #FFFFFF; --text2: #C7CBD4; --text3: #8A8F9C; --text4: #6B7280;
  --green: #8FD19E; --greenBg: #1F3A2A; --warn: #F5C26B; --blue: #7FB2F0; --red: #FF6B6B; --accentText: #F5A623;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #F3F4F6; --card: #FFFFFF; --card2: #ECEEF2; --cellData: #E1F2E5; --line: #D5D9E0; --chip: #E3E6EB;
  --text: #1C1F26; --text2: #333845; --text3: #5C6270; --text4: #868C99;
  --green: #23803F; --greenBg: #DDF1E2; --warn: #9A6200; --blue: #2563C9; --red: #D23F3F; --accentText: #B86A00;
}
html, body { background: var(--bg); }
input::placeholder, textarea::placeholder { color: var(--text4); }
`;
const resolveTheme = (pref) => (pref === "auto" ? (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : pref === "light" ? "light" : "dark");
function applyTheme(pref) {
  if (typeof document === "undefined") return;
  const mode = resolveTheme(pref);
  document.documentElement.setAttribute("data-theme", mode);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", mode === "light" ? "#F3F4F6" : "#1C1F26");
}
const readThemePref = () => { try { return localStorage.getItem(THEME_KEY) || "dark"; } catch (e) { return "dark"; } };
if (typeof document !== "undefined") {
  const st = document.createElement("style");
  st.textContent = THEME_CSS;
  document.head.appendChild(st);
  applyTheme(readThemePref());
  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => { if (readThemePref() === "auto") applyTheme("auto"); };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
  }
}

// キーの順番が違っても同じ内容として比べるための文字列化(クラウドのjsonbは順番を保たないため)
const canonStr = (v) => JSON.stringify(v, (k, val) => (val && typeof val === "object" && !Array.isArray(val) ? Object.keys(val).sort().reduce((o, key) => { o[key] = val[key]; return o; }, {}) : val)); // ファイルを渡すたびに番号を上げていく(トムが更新を確認できるように)

// ------------------- PDFを直接組み立てる仕組み(jsPDF)。ブラウザの印刷機能に頼らず、改ページを自分で完全に制御する -------------------
// PDF用の日本語フォント。アプリと一緒に置いてあるもの(電波がなくても使える)を優先し、無ければネットから取る
const JP_FONT_URL = "/MPLUS1p-Regular.ttf";
const JP_FONT_FALLBACK_URL = "https://raw.githubusercontent.com/google/fonts/main/ofl/mplus1p/MPLUS1p-Regular.ttf";
let _jpFontBase64Cache = null;
async function loadJapaneseFontBase64() {
  if (_jpFontBase64Cache) return _jpFontBase64Cache;
  let res = null;
  try { res = await fetch(JP_FONT_URL); } catch (e) { res = null; }
  if (!res || !res.ok || !(res.headers.get("content-type") || "").match(/font|octet|ttf/)) res = await fetch(JP_FONT_FALLBACK_URL);
  const buf = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  _jpFontBase64Cache = btoa(binary);
  return _jpFontBase64Cache;
}

const PDF_PAGE_W = 297; // A4横向き mm
const PDF_PAGE_H = 210;
const PDF_MARGIN = 12;
const PDF_CONTENT_W = PDF_PAGE_W - PDF_MARGIN * 2;
const PDF_CONTENT_BOTTOM = PDF_PAGE_H - PDF_MARGIN;

// 請求書の「内訳」に並べる行 [ラベル, 金額, 太字]
function invoiceSummaryLines(rows, summary) {
  const sum = (k) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
  const lines = [
    ["人工", sum("ninku")],
    ["残業代", sum("overtime")],
    ["燃料費", sum("transport")],
    ["高速代", sum("highway")],
    ["諸経費", sum("miscExpense")],
  ].filter(([, v]) => v > 0);
  lines.push(["小計（税抜）", summary.subtotal, true]);
  summary.rates.forEach((x) => {
    lines.push([`${x.rate}%対象（税抜）`, x.base]);
    lines.push([`消費税（${x.rate}%）`, x.tax]);
  });
  if (summary.rates.length > 0 && summary.nonTaxable > 0) lines.push(["消費税の対象外（立替の交通費など）", summary.nonTaxable]);
  lines.push(["ご請求額（税込）", summary.total, true]);
  return lines;
}

async function generateInvoicePdf({ year, month, editableRows, issuer, invoiceNumber, clientName, issueDate, bankInfo, note, summary, periodText, pdfLayout }) {
  const displayTotal = summary.total;
  const fontBase64 = await loadJapaneseFontBase64();
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.addFileToVFS("MPLUS1p-Regular.ttf", fontBase64);
  doc.addFont("MPLUS1p-Regular.ttf", "jp", "normal");
  doc.addFont("MPLUS1p-Regular.ttf", "jp", "bold"); // 太字も同じフォントを割り当てる(登録しないと日本語非対応フォントに置き換わって文字化けする)
  doc.setFont("jp");

  const summaryItems = invoiceSummaryLines(editableRows, summary);

  // ---- 1ページ目: ヘッダー・請求額・内訳 ----
  let y = PDF_MARGIN;
  doc.setFontSize(20);
  doc.text("請求書", PDF_PAGE_W / 2, y + 6, { align: "center" });
  y += 18;

  doc.setFontSize(12);
  doc.text(clientName || "", PDF_MARGIN, y);
  doc.setFontSize(9);
  doc.setTextColor(120);
  doc.text("御中", PDF_MARGIN, y + 6);
  doc.setTextColor(0);

  doc.setFontSize(9);
  doc.text(issueDate || "", PDF_PAGE_W - PDF_MARGIN, y - 4, { align: "right" });
  doc.text(issuer || "", PDF_PAGE_W - PDF_MARGIN, y + 2, { align: "right" });
  if (invoiceNumber) {
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(`登録番号：${invoiceNumber}`, PDF_PAGE_W - PDF_MARGIN, y + 8, { align: "right" });
    doc.setTextColor(0);
  }
  y += 18;

  doc.setDrawColor(220);
  doc.setFillColor(245, 245, 245);
  doc.rect(PDF_MARGIN, y, PDF_CONTENT_W, 12, "FD");
  doc.setFontSize(10);
  doc.text(`${periodText} ご請求額（税込）`, PDF_MARGIN + 4, y + 8);
  doc.setFontSize(15);
  doc.text(yen(displayTotal), PDF_PAGE_W - PDF_MARGIN - 4, y + 8.5, { align: "right" });
  y += 20;

  doc.setDrawColor(200);
  doc.rect(PDF_MARGIN, y, PDF_CONTENT_W, 8 + summaryItems.length * 7);
  doc.setFontSize(9);
  doc.setTextColor(90);
  doc.text("内訳", PDF_MARGIN + 4, y + 6);
  doc.setTextColor(0);
  let sy = y + 6;
  summaryItems.forEach(([label, sum, strong], i) => {
    sy += 7;
    doc.setFontSize(strong ? 10 : 9);
    doc.text(label, PDF_MARGIN + 4, sy);
    doc.text(yen(sum), PDF_PAGE_W - PDF_MARGIN - 4, sy, { align: "right" });
    if (i < summaryItems.length - 1) {
      doc.setDrawColor(230);
      doc.line(PDF_MARGIN + 4, sy + 2, PDF_PAGE_W - PDF_MARGIN - 4, sy + 2);
    }
  });

  if (bankInfo || note) {
    y = y + 8 + summaryItems.length * 7 + 10;
    if (bankInfo) {
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text("振込先", PDF_MARGIN, y);
      doc.setTextColor(0);
      doc.setFontSize(9);
      const lines = doc.splitTextToSize(bankInfo, PDF_CONTENT_W / 2 - 4);
      doc.text(lines, PDF_MARGIN, y + 5);
    }
    if (note) {
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text("備考", PDF_MARGIN + PDF_CONTENT_W / 2, y);
      doc.setTextColor(0);
      doc.setFontSize(9);
      const lines = doc.splitTextToSize(note, PDF_CONTENT_W / 2 - 4);
      doc.text(lines, PDF_MARGIN + PDF_CONTENT_W / 2, y + 5);
    }
  }

  // ---- 明細ページ ----
  if (pdfLayout === "landscape") {
    drawPdfLandscapeTable(doc, editableRows);
  } else {
    drawPdfPortraitTable(doc, editableRows, summary.subtotal);
  }

  // ---- 全ページにフッター(ページ番号)をつける ----
  const totalPages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setTextColor(150);
    doc.text(`${p} / ${totalPages} ページ`, PDF_PAGE_W - PDF_MARGIN, PDF_PAGE_H - 6, { align: "right" });
    doc.setTextColor(0);
  }

  return doc;
}

// 縦表示(日付が縦に並ぶ)のPDFページを描く
function drawPdfPortraitTable(doc, rows, displayTotal) {
  const cols = [
    { key: "dateLabel", label: "日にち", w: 17 },
    { key: "nameLabel", label: "名前", w: 19 },
    { key: "siteLabel", label: "現場名", w: 38 },
    { key: "addressLabel", label: "現場の住所", w: 43 },
    { key: "ninku", label: "人工", w: 21, num: true },
    { key: "overtime", label: "残業代", w: 21, num: true },
    { key: "transport", label: "燃料費", w: 23, num: true, breakdown: "transports" },
    { key: "highway", label: "高速代", w: 23, num: true, breakdown: "highways" },
    { key: "miscExpense", label: "諸経費", w: 23, num: true, breakdown: "expenses" },
    { key: "total", label: "金額（税抜）", w: 25, num: true, bold: true },
  ];
  const scale = PDF_CONTENT_W / cols.reduce((s, c) => s + c.w, 0);
  cols.forEach((c) => (c.w = c.w * scale));
  let colX = [];
  let x = PDF_MARGIN;
  cols.forEach((c) => { colX.push(x); x += c.w; });

  doc.addPage();
  let y = PDF_MARGIN;

  const drawHeaderRow = () => {
    doc.setFillColor(237, 237, 237);
    doc.setDrawColor(200);
    doc.rect(PDF_MARGIN, y, PDF_CONTENT_W, 8, "FD");
    doc.setFontSize(8.5);
    cols.forEach((c, i) => {
      doc.text(c.label, colX[i] + 2, y + 5.5);
    });
    y += 8;
  };
  drawHeaderRow();

  const breakdownText = (r, key) => {
    const list = r[key];
    if (!list || list.length === 0) return [];
    return list.map((item) => {
      if (key === "transports") return `${item.memo || "移動"} ${yen(transportItemTotal(item))}`;
      if (key === "highways") return `${item.fromIC ? `${item.fromIC}IC〜${item.toIC}IC` : "高速代"} ${yen(highwayItemTotal(item))}`;
      return `${item.label} ${yen(item.amount)}`;
    });
  };

  rows.forEach((r) => {
    // この行の高さを計算(折り返しがあれば伸ばす)
    let maxLines = 1;
    const cellLines = cols.map((c) => {
      const raw = c.num ? yen(r[c.key]) : String(r[c.key] || "");
      const lines = doc.splitTextToSize(raw, c.w - 4);
      const extra = c.breakdown ? breakdownText(r, c.breakdown) : [];
      const extraLines = extra.length ? doc.splitTextToSize(extra.join("\n"), c.w - 4) : [];
      const total = lines.length + extraLines.length;
      if (total > maxLines) maxLines = total;
      return { lines, extraLines };
    });
    const rowH = Math.max(8, maxLines * 4 + 2);

    if (y + rowH > PDF_CONTENT_BOTTOM) {
      doc.addPage();
      y = PDF_MARGIN;
      drawHeaderRow();
    }

    doc.setDrawColor(210);
    cols.forEach((c, i) => {
      doc.rect(colX[i], y, c.w, rowH);
      doc.setFontSize(8);
      doc.setFont("jp", c.bold ? "bold" : "normal");
      const { lines, extraLines } = cellLines[i];
      let ly = y + 4;
      lines.forEach((line) => {
        doc.text(line, c.num ? colX[i] + c.w - 2 : colX[i] + 2, ly, { align: c.num ? "right" : "left" });
        ly += 4;
      });
      if (extraLines.length) {
        doc.setFontSize(6);
        doc.setTextColor(130);
        extraLines.forEach((line) => {
          doc.text(line, colX[i] + c.w - 2, ly, { align: "right" });
          ly += 3;
        });
        doc.setTextColor(0);
      }
      doc.setFont("jp", "normal");
    });
    y += rowH;
  });

  y += 2;
  if (y + 8 > PDF_CONTENT_BOTTOM) { doc.addPage(); y = PDF_MARGIN; }
  doc.setFillColor(245, 245, 245);
  doc.setDrawColor(200);
  doc.rect(PDF_MARGIN, y, PDF_CONTENT_W, 8, "FD");
  doc.setFontSize(10);
  doc.text(`明細合計（税抜）　${yen(displayTotal)}`, PDF_PAGE_W - PDF_MARGIN - 3, y + 5.5, { align: "right" });
}

// 横表示(日付が横に並ぶ)のPDFページを描く
function drawPdfLandscapeTable(doc, rows) {
  const fieldRows = [
    { key: "dateLabel", label: "日にち" },
    { key: "nameLabel", label: "名前" },
    { key: "siteLabel", label: "現場名" },
    { key: "addressLabel", label: "現場の住所" },
    { key: "ninku", label: "人工", num: true },
    { key: "overtime", label: "残業代", num: true },
    { key: "transport", label: "燃料費", num: true, breakdown: "transports" },
    { key: "highway", label: "高速代", num: true, breakdown: "highways" },
    { key: "miscExpense", label: "諸経費", num: true, breakdown: "expenses" },
    { key: "total", label: "金額（税抜）", num: true, bold: true },
  ];
  const CHUNK_SIZE = 5;
  const labelW = 26;
  const colW = (PDF_CONTENT_W - labelW) / CHUNK_SIZE;

  const breakdownText = (r, key) => {
    const list = r[key];
    if (!list || list.length === 0) return [];
    return list.map((item) => {
      if (key === "transports") return `${item.memo || "移動"} ${yen(transportItemTotal(item))}`;
      if (key === "highways") return `${item.fromIC ? `${item.fromIC}IC〜${item.toIC}IC` : "高速代"} ${yen(highwayItemTotal(item))}`;
      return `${item.label} ${yen(item.amount)}`;
    });
  };

  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    doc.addPage();
    let y = PDF_MARGIN;

    fieldRows.forEach((fr) => {
      // この段の高さを計算
      let maxLines = 1;
      const cellData = chunk.map((r) => {
        const raw = fr.num ? yen(r[fr.key]) : String(r[fr.key] || "");
        const lines = doc.splitTextToSize(raw, colW - 4);
        const extra = fr.breakdown ? breakdownText(r, fr.breakdown) : [];
        const extraLines = extra.length ? doc.splitTextToSize(extra.join("\n"), colW - 4) : [];
        const total = lines.length + extraLines.length;
        if (total > maxLines) maxLines = total;
        return { lines, extraLines };
      });
      const rowH = Math.max(8, maxLines * 4 + 2);

      if (y + rowH > PDF_CONTENT_BOTTOM) {
        doc.addPage();
        y = PDF_MARGIN;
      }

      doc.setDrawColor(210);
      doc.setFillColor(237, 237, 237);
      doc.rect(PDF_MARGIN, y, labelW, rowH, "FD");
      doc.setFontSize(8.5);
      doc.setFont("jp", "bold");
      doc.text(fr.label, PDF_MARGIN + 2, y + 5);
      doc.setFont("jp", "normal");

      chunk.forEach((r, ci) => {
        const cx = PDF_MARGIN + labelW + ci * colW;
        doc.rect(cx, y, colW, rowH);
        doc.setFontSize(8);
        doc.setFont("jp", fr.bold ? "bold" : "normal");
        const { lines, extraLines } = cellData[ci];
        let ly = y + 4;
        lines.forEach((line) => {
          doc.text(line, fr.num ? cx + colW - 2 : cx + 2, ly, { align: fr.num ? "right" : "left" });
          ly += 4;
        });
        if (extraLines.length) {
          doc.setFontSize(6);
          doc.setTextColor(130);
          extraLines.forEach((line) => {
            doc.text(line, cx + colW - 2, ly, { align: "right" });
            ly += 3;
          });
          doc.setTextColor(0);
        }
        doc.setFont("jp", "normal");
      });
      y += rowH;
    });
  }
}

// 諸経費リストの合計金額
const expensesTotal = (expenses) => (expenses || []).reduce((s, e) => s + Number(e.amount || 0), 0);
// 昔のバージョンで「諸経費」として保存されてしまった交通費・燃料費・高速代を判定(表示の振り分け用)
const isTransportLikeLabel = (label) => /交通費|燃料|高速/.test(label || "");
// expensesを「移動経費っぽいもの」と「それ以外の諸経費」に振り分ける
const splitLegacyTransportExpenses = (expenses) => {
  const transportLike = [];
  const other = [];
  (expenses || []).forEach((e) => (isTransportLikeLabel(e.label) ? transportLike.push(e) : other.push(e)));
  return { transportLike, other };
};
// 燃料費1件分の金額(距離×単価、往復で×2)
const transportItemTotal = (t) => {
  if (t.__legacyAmount !== undefined) return Number(t.__legacyAmount || 0);
  const fuel = Number(t.km || 0) * Number(t.ratePerKm || 0) * (t.roundTripKm ? 2 : 1);
  // 昔のデータ(高速代が同じ項目に混ざっていたもの)への後方互換
  const legacyHighway = t.useHighway ? Number(t.highwayOneWay || 0) * (t.roundTrip ? 2 : 1) : 0;
  return Math.round(fuel + legacyHighway);
};
// 燃料費リストの合計金額
const transportsTotal = (transports) => (transports || []).reduce((s, t) => s + transportItemTotal(t), 0);
// 高速代1件分の金額(金額×往復)
const highwayItemTotal = (h) => Math.round(Number(h.amount || 0) * (h.roundTrip ? 2 : 1));
// 高速代リストの合計金額
const highwaysTotal = (highways) => (highways || []).reduce((s, h) => s + highwayItemTotal(h), 0);
// ---------- 消費税 ----------
// どの項目に消費税をかけるか(設定画面で変更できる)。交通費(燃料費・高速代)は実費の立替として「対象外」にするのが初期値
const DEFAULT_TAX_CATS = { ninku: true, overtime: true, transport: false, highway: false, expense: true };
let TAX_CATS = { ...DEFAULT_TAX_CATS }; // InvoiceAppが設定値で上書きする
const TAX_CAT_LABELS = { ninku: "人工", overtime: "残業代", transport: "燃料費", highway: "高速代", expense: "諸経費" };
const taxRateOf = (p) => (p && p.taxEnabled ? Number(p.taxRate || 0) : 0);
// 1人分の各項目の金額(税抜)
const personParts = (p) => ({
  ninku: Number(p.ninku || 0),
  overtime: Number(p.overtimeAmount || 0),
  transport: transportsTotal(p.transports) + expensesTotal(splitLegacyTransportExpenses(p.expenses).transportLike),
  highway: highwaysTotal(p.highways),
  expense: expensesTotal(splitLegacyTransportExpenses(p.expenses).other),
});
const partsSum = (pt) => pt.ninku + pt.overtime + pt.transport + pt.highway + pt.expense;
const taxablePartOf = (pt) => Object.keys(TAX_CAT_LABELS).reduce((s, k) => s + (TAX_CATS[k] ? pt[k] : 0), 0);
// 1人分の消費税(目安表示用。請求書では税率ごとにまとめて1回だけ端数を切り捨てる)
const totalTax = (p) => Math.floor(taxablePartOf(personParts(p)) * taxRateOf(p) / 100);
const personAmount = (p) => partsSum(personParts(p)) + totalTax(p);
const jobTotal = (j) => personAmount(j) + (j.extraPeople || []).reduce((s, p) => s + personAmount(p), 0);
// その日全体(複数件)の合計金額
const dayTotal = (jobs) => (jobs || []).reduce((s, j) => s + jobTotal(j), 0);
// 項目単体にかかる消費税(入力画面の目安表示)
const partTax = (amount, cat, rate) => (TAX_CATS[cat] && rate > 0 ? Math.floor(Number(amount || 0) * rate / 100) : null);

// 請求書1枚分の集計(インボイス制度：税率ごとに区分した合計と、税率ごとに1回だけ端数処理した消費税)
// rows: { ninku, overtime, transport, highway, miscExpense, taxRate }
function calcInvoiceSummary(rows) {
  const byRate = {};
  let subtotal = 0;
  let nonTaxable = 0;
  rows.forEach((r) => {
    const pt = { ninku: Number(r.ninku || 0), overtime: Number(r.overtime || 0), transport: Number(r.transport || 0), highway: Number(r.highway || 0), expense: Number(r.miscExpense || 0) };
    const all = partsSum(pt);
    const rate = Number(r.taxRate || 0);
    const taxable = rate > 0 ? taxablePartOf(pt) : 0;
    subtotal += all;
    if (taxable > 0) byRate[rate] = (byRate[rate] || 0) + taxable;
    nonTaxable += all - taxable;
  });
  const rates = Object.keys(byRate).map(Number).sort((a, b) => b - a).map((rate) => ({ rate, base: byRate[rate], tax: Math.floor(byRate[rate] * rate / 100) }));
  const taxTotal = rates.reduce((s, x) => s + x.tax, 0);
  return { subtotal, rates, nonTaxable, taxTotal, total: subtotal + taxTotal };
}

// ---------- 締め日と請求期間 ----------
const lastDayOf = (y, m) => new Date(y, m, 0).getDate();
const closingNum = (closingDay) => (!closingDay || closingDay === "末日" ? 99 : Number(String(closingDay).replace(/[^0-9]/g, "")) || 99);
// 「y年m月分」の請求期間(締め日が20日なら 前月21日〜当月20日)
function invoicePeriod(y, m, closingDay) {
  const n = closingNum(closingDay);
  const endDay = Math.min(n, lastDayOf(y, m));
  if (n >= lastDayOf(y, m) || n >= 31) {
    return { start: keyOf(y, m, 1), end: keyOf(y, m, lastDayOf(y, m)), label: `${m}月1日〜${m}月${lastDayOf(y, m)}日`, isMonth: true };
  }
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const pEnd = Math.min(n, lastDayOf(py, pm));
  const start = pEnd + 1 > lastDayOf(py, pm) ? keyOf(y, m, 1) : keyOf(py, pm, pEnd + 1);
  const [, sm, sd] = start.split("-").map(Number);
  return { start, end: keyOf(y, m, endDay), label: `${sm}月${sd}日〜${m}月${endDay}日`, isMonth: false };
}
const inPeriod = (k, per) => k >= per.start && k <= per.end;
const dateLabelOf = (k) => { const [, mm, dd] = k.split("-").map(Number); return `${mm}月${dd}日`; };

// 請求書用：1行=1人分のデータ
function buildPersonRows(entries, per) {
  const out = [];
  Object.entries(entries)
    .filter(([k]) => inPeriod(k, per))
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([k, jobs]) => {
      (jobs || []).forEach((j) => {
        const day = Number(k.split("-")[2]);
        const base = { date: k, day, company: j.company || "（会社未設定）", site: j.site || "", siteAddress: j.siteAddress || "" };
        [{ ...j, name: j.personName || "" }, ...(j.extraPeople || [])].forEach((p) => {
          const split = splitLegacyTransportExpenses(p.expenses);
          const pt = personParts(p);
          if (partsSum(pt) === 0) return; // 0円の予定(自社の予定など)は請求書に載せない
          out.push({
            ...base, name: p.name || "",
            ninku: pt.ninku, overtime: pt.overtime,
            transport: pt.transport,
            transports: [...(p.transports || []), ...split.transportLike.map((e) => ({ id: e.id, memo: e.label, km: "", ratePerKm: "", __legacyAmount: e.amount }))],
            highway: pt.highway, highways: p.highways || [],
            miscExpense: pt.expense, expenses: split.other,
            taxRate: taxRateOf(p),
            total: partsSum(pt),
          });
        });
      });
    });
  return out;
}
// 会社ごとの請求額(インボイスの計算方法で)
function companyTotals(personRows) {
  const map = {};
  personRows.forEach((r) => { (map[r.company] = map[r.company] || []).push(r); });
  return Object.entries(map).map(([c, rs]) => [c, calcInvoiceSummary(rs)]);
}

// 諸経費のよく使う項目名プリセット
const EXPENSE_LABEL_PRESETS = ["宿泊費"];

const emptyTransport = () => ({ id: Date.now() + Math.random(), memo: "", km: "", ratePerKm: "20", roundTripKm: false });
const emptyHighway = () => ({ id: Date.now() + Math.random(), fromIC: "", toIC: "", amount: "", roundTrip: false });

// ---------- 時間(請求書には載らない) ----------
const timeLabel = (j) => (j && j.startTime ? `${j.startTime}〜${j.endTime || ""}` : "");
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ""); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
// 1日の中の仕事を、開始時刻の早い順に並べる(時刻なしは後ろ、元の順番は保つ)
const sortJobsByTime = (list) => list
  .map((j, i) => [j, i])
  .sort(([a, ia], [b, ib]) => { const ta = a.startTime || "99:99"; const tb = b.startTime || "99:99"; return ta < tb ? -1 : ta > tb ? 1 : ia - ib; })
  .map(([j]) => j);
const DEFAULT_AUTO_OT = { enabled: false, endOfDay: "17:00" };
// ---------- スタンプ(カレンダーに出す短い文字。3文字まで) ----------
const STAMP_PRESETS = ["休日", "予定", "☂️", "⭐", "🏠", "🎉"];
// 入力から最初の1文字だけ取り出す(絵文字も1文字として数える)
const oneGrapheme = (v) => {
  const t = String(v || "").trim();
  if (!t) return "";
  try {
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      const it = new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(t)[Symbol.iterator]().next();
      return it.value ? it.value.segment : "";
    }
  } catch (e) { /* 古い端末 */ }
  return Array.from(t)[0] || "";
};
// 入力から最初の3文字まで取り出す(「休日」「予定」「祝」など。絵文字も1文字)
const shortMark = (v) => {
  const t = String(v || "").trim();
  if (!t) return "";
  try {
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      return Array.from(new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(t)).slice(0, 3).map((x) => x.segment).join("");
    }
  } catch (e) { /* 古い端末 */ }
  return Array.from(t).slice(0, 3).join("");
};
const Stamp = ({ mark, size = 14, style }) => (mark ? (
  <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: size + 6, height: size + 6, borderRadius: 6, background: "rgba(245,166,35,0.18)", border: "1px solid rgba(245,166,35,0.6)", color: "var(--accentText)", fontSize: size, fontWeight: 800, lineHeight: 1, flexShrink: 0, ...style }}>{mark}</span>
) : null);
function StampPicker({ value, onChange }) {
  const [custom, setCustom] = useState(value && !STAMP_PRESETS.includes(value) ? value : "");
  return (
    <>
      <ChipRow>
        <Chip active={!value} onClick={() => { onChange(""); setCustom(""); }}>なし</Chip>
        {STAMP_PRESETS.map((m) => (
          <Chip key={m} active={value === m} onClick={() => { onChange(value === m ? "" : m); setCustom(""); }}>{m}</Chip>
        ))}
      </ChipRow>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
        <span style={{ color: "var(--text3)", fontSize: 12, flexShrink: 0 }}>好きな文字（3文字まで）</span>
        <input
          value={custom}
          onChange={(e) => { const g = shortMark(e.target.value); setCustom(g); onChange(g); }}
          placeholder="例: 休日・祝・🍺"
          style={{ ...inputStyle, width: 130, boxSizing: "border-box", fontSize: 16, textAlign: "center" }}
        />
      </div>
    </>
  );
}

// 時間のプリセット("08:00〜17:00" / "08:00〜")。いつも時間の早い順に並べる
const timeKeyOf = (start, end) => (start ? `${start}〜${end || ""}` : "");
const sortTimePresets = (list) => [...new Set(list)].sort((a, b) => a.localeCompare(b));
function TimePresetChips({ presets, current, onPick, editing, onDelete }) {
  if (!presets || presets.length === 0) return null;
  return (
    <ChipRow>
      {sortTimePresets(presets).map((t) => (
        <ChipWithDelete key={t} editing={editing} onDelete={() => onDelete && onDelete(t)}>
          <Chip active={current === t} onClick={() => (editing ? null : onPick(t))}>{t}</Chip>
        </ChipWithDelete>
      ))}
    </ChipRow>
  );
}

// ---------- 取引先ごとの色 ----------
// 赤・青・橙・緑…と暖色と寒色を交互に並べた8色(ダーク・ライトどちらでも見やすい)。新しい取引先には、まだ使われていない色から自動で付ける
const COMPANY_PALETTE = ["#E03131", "#3B82F6", "#F97316", "#22A06B", "#EAB308", "#8B5CF6", "#EC4899", "#92400E"];
let COMPANY_COLORS = {}; // InvoiceAppが設定値で上書きする
const companyColor = (name) => (name && COMPANY_COLORS[name]) || "#8A8F9C";
const ColorDot = ({ name, size = 8, style }) => (
  <span aria-hidden="true" style={{ display: "inline-block", width: size, height: size, borderRadius: size, background: companyColor(name), flexShrink: 0, ...style }} />
);
const DEFAULT_LOCK_SCREEN = { enabled: false, token: null, alarm: "60" };
// iPhoneのカレンダーが読みに来る、予定の配信先(Supabase Edge Function)
const CALENDAR_FEED_BASE = "https://rowqfnkhpidsquutnzfq.supabase.co/functions/v1/calendar-feed";

const emptyJob = (taxEnabled = false, taxRate = 10) => ({
  startTime: "", endTime: "", mark: "",
  company: "", site: "", siteAddress: "", contactName: "", contactPhone: "", personName: "", ninku: 0, overtimeMode: "time", overtimeMin: 0,
  overtimeRatePerHour: 2500, overtimeAmount: 0, expenses: [], transports: [], highways: [], extraPeople: [], memo: "",
  taxEnabled, taxRate,
});

function InvoiceApp({ onLogout, onBackToAdmin, userId }) {
  const [year, setYear] = useState(todayObj.getFullYear());
  const [month, setMonth] = useState(todayObj.getMonth() + 1);
  const [view, setView] = useState("calendar"); // calendar | dayJobs | jobEdit | invoice
  const [selectedDate, setSelectedDate] = useState(null);
  const [editingIndex, setEditingIndex] = useState(null); // どの仕事を編集中か(nullなら新規追加)
  const [prefillJob, setPrefillJob] = useState(null); // 「人を追加する」で使う、会社・現場だけ引き継いだ下書き
  const [peekDate, setPeekDate] = useState(null);
  const [jumpDetailIdx, setJumpDetailIdx] = useState(null); // ホームの仕事行からそのまま詳細を開く時の仕事番号

  const [entries, setEntries] = useState({}); // { "2026-08-07": [job, job, ...] }
  const [companies, setCompanies] = useState([]);
  const [sitePresets, setSitePresets] = useState([]); // 現場名プリセット
  const [contactPresets, setContactPresets] = useState([]); // 担当者(名前+電話番号)のセットプリセット(旧・未使用)
  const [relations, setRelations] = useState({ companies: [], persons: [] }); // 関係先ノート(会社枠・個人枠)
  const [askAddRelations, setAskAddRelations] = useState(true); // 担当者を関係先ノートに追加するか聞くか(設定・初期値は聞く)
  const [siteAddresses, setSiteAddresses] = useState({}); // 現場名 → 住所(現場名と住所をセットで覚える)
  const [expenseLabelPresets, setExpenseLabelPresets] = useState(["宿泊費"]); // 諸経費の項目名プリセット
  const [namePresets, setNamePresets] = useState([]); // 名前プリセット
  const [timePresets, setTimePresets] = useState([]); // 時間のプリセット
  const [ninkuPresets, setNinkuPresets] = useState([25000, 20000, 18000]);
  const [overtimeRatePresets, setOvertimeRatePresets] = useState([2500]); // 時給換算プリセット
  const [comboPresets, setComboPresets] = useState([]); // セットプリセット
  const [routes, setRoutes] = useState([]); // 燃料費プリセット { id, label, km }
  const [highwayPresets, setHighwayPresets] = useState([]); // 高速代プリセット { id, label, amount }
  const [profile, setProfile] = useState({ issuerName: "", bankInfo: "", closingDay: "末日", invoiceNumber: "" }); // 発行者名・振込先・締め日・登録番号(共通設定)
  const [paymentStatus, setPaymentStatus] = useState({}); // { "2026-8-A社": true, ... } 入金済みかどうか
  const [pdfLayout, setPdfLayout] = useState("portrait"); // "portrait"(縦表示・今の形) | "landscape"(横表示・日付が横並び)
  const [alwaysTaxEnabled, setAlwaysTaxEnabled] = useState(false); // ONの時、新規入力は毎回自動で消費税がかかる
  const [alwaysTaxRate, setAlwaysTaxRate] = useState(10);
  const [taxCats, setTaxCats] = useState({ ...DEFAULT_TAX_CATS }); // どの項目に消費税をかけるか
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  const [autoOvertime, setAutoOvertime] = useState({ ...DEFAULT_AUTO_OT }); // 終了時刻から残業を自動で入れる
  const [lockScreen, setLockScreen] = useState({ ...DEFAULT_LOCK_SCREEN }); // 当日の予定をロック画面に表示(iPhoneのカレンダー連携)
  const [tutorialDone, setTutorialDone] = useState(true); // 使い方の案内を見たか(新しい人だけfalseで始まる)
  TAX_CATS = taxCats; // 計算用の共通設定に反映(画面を描くたびに最新にする)
  const [companyColors, setCompanyColors] = useState({}); // 取引先ごとの色
  COMPANY_COLORS = companyColors;

  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState("idle");
  const [saveError, setSaveError] = useState("");

  const hadLocalRef = useRef(false);
  const [syncState, setSyncState] = useState("off"); // off | syncing | ok | error | unavailable
  const [syncConflict, setSyncConflict] = useState(null); // { remote, rev }
  const syncReadyRef = useRef(false);
  const lastSyncedRef = useRef(null); // クラウドに入っている内容(文字列)
  const revRef = useRef(null); // 最後に同期した時のクラウド側 updated_at
  const pushTimerRef = useRef(null);
  const latestPayloadRef = useRef(null); // 今のデータ(文字列)。電波が戻った時に送る用
  // 端末内の保存場所はアカウントごとに分ける(同じスマホで別の人がログインしても混ざらないように)
  const DATA_KEY = `${STORAGE_KEY}:${userId || "local"}`;
  const SYNC_META_KEY = `invoice-app-sync-v1:${userId || "local"}`;

  // 操作しながら進む案内(はじめての人・設定から見直す時)
  useEffect(() => {
    tourStore.set(!loading && !tutorialDone, () => setTutorialDone(true));
  }, [loading, tutorialDone]);
  useEffect(() => () => tourStore.set(false, null), []);

  const applyData = (data) => {
    setEntries(data.entries || {});
    setCompanies(data.companies || []);
    setSitePresets(data.sitePresets || []);
    setContactPresets(data.contactPresets || []);
    setRelations(data.relations || { companies: [], persons: [] });
    setAskAddRelations(data.askAddRelations ?? true);
    setSiteAddresses(data.siteAddresses || {});
    setExpenseLabelPresets(data.expenseLabelPresets || ["宿泊費"]);
    setNamePresets(data.namePresets || []);
    setNinkuPresets(data.ninkuPresets || [25000, 20000, 18000]);
    setOvertimeRatePresets(data.overtimeRatePresets || [2500]);
    setComboPresets(data.comboPresets || []);
    setRoutes(data.routes || []);
    setHighwayPresets(data.highwayPresets || []);
    setProfile(data.profile || { issuerName: "", bankInfo: "", closingDay: "末日", invoiceNumber: "" });
    setPaymentStatus(data.paymentStatus || {});
    setPdfLayout(data.pdfLayout || "portrait");
    setAlwaysTaxEnabled(!!data.alwaysTaxEnabled);
    setAlwaysTaxRate(data.alwaysTaxRate || 10);
    setTaxCats({ ...DEFAULT_TAX_CATS, ...(data.taxCats || {}) });
    setCompanyColors(data.companyColors || {});
    setTimePresets(data.timePresets || []);
    setTutorialDone(data.tutorialDone ?? true);
    setAutoOvertime({ ...DEFAULT_AUTO_OT, ...(data.autoOvertime || {}) });
    setLockScreen({ ...DEFAULT_LOCK_SCREEN, ...(data.lockScreen || {}) });
  };

  const getDataObj = () => ({ entries, companies, sitePresets, contactPresets, relations, askAddRelations, siteAddresses, expenseLabelPresets, namePresets, ninkuPresets, overtimeRatePresets, comboPresets, routes, highwayPresets, profile, paymentStatus, pdfLayout, alwaysTaxEnabled, alwaysTaxRate, taxCats, tutorialDone, autoOvertime, lockScreen, companyColors, timePresets });

  useEffect(() => {
    try {
      let raw = localStorage.getItem(DATA_KEY);
      if (!raw) {
        // 旧バージョン(アカウントで分けていなかった頃)のデータの引き継ぎ
        // 持ち主が分かる時はその人だけ、持ち主の記録がない古いデータは最初にログインした人が引き継ぐ
        const legacy = localStorage.getItem(STORAGE_KEY);
        if (legacy) {
          let owner = null;
          try { const lm = JSON.parse(localStorage.getItem("invoice-app-sync-v1") || "null"); owner = lm && lm.uid; } catch (e) { /* 無視 */ }
          if (!owner || owner === userId) {
            raw = legacy;
            localStorage.setItem(DATA_KEY, legacy);
            const lmRaw = localStorage.getItem("invoice-app-sync-v1");
            if (lmRaw) localStorage.setItem(SYNC_META_KEY, lmRaw);
            localStorage.removeItem(STORAGE_KEY);
            localStorage.removeItem("invoice-app-sync-v1");
          }
        }
      }
      if (raw) {
        hadLocalRef.current = true;
        applyData(JSON.parse(raw));
      }
    } catch (e) {
      // 初回起動、または読み込み失敗。初期状態のまま進める
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    setSaveStatus("saving");
    try {
      const payload = JSON.stringify(getDataObj());
      localStorage.setItem(DATA_KEY, payload);
      latestPayloadRef.current = payload;
      setSaveStatus("saved");
      // クラウド保存: 内容が変わっていたら少し待ってから送る
      if (syncReadyRef.current && userId && canonStr(JSON.parse(payload)) !== lastSyncedRef.current) {
        saveSyncMeta({ dirty: true });
        if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
        pushTimerRef.current = setTimeout(() => pushToCloud(payload), 2500);
      }
    } catch (e) {
      setSaveStatus("error");
      setSaveError(e && e.message ? e.message : String(e));
    }
  }, [entries, companies, sitePresets, contactPresets, relations, askAddRelations, siteAddresses, expenseLabelPresets, namePresets, ninkuPresets, overtimeRatePresets, comboPresets, routes, highwayPresets, profile, paymentStatus, pdfLayout, alwaysTaxEnabled, alwaysTaxRate, taxCats, tutorialDone, autoOvertime, lockScreen, companyColors, timePresets, loading]);

  // 取引先の一覧(プリセット＋入力済みの仕事)。色がまだ付いていない取引先には自動で色を付ける
  const allCompanies = useMemo(() => {
    const set = new Set(companies.filter(Boolean));
    Object.keys(entries).sort().forEach((k) => (entries[k] || []).forEach((j) => { if (j.company) set.add(j.company); }));
    return [...set];
  }, [entries, companies]);
  useEffect(() => {
    if (loading) return;
    const missing = allCompanies.filter((c) => !companyColors[c]);
    if (missing.length === 0) return;
    const next = { ...companyColors };
    missing.forEach((c) => {
      const used = {};
      Object.values(next).forEach((col) => { used[col] = (used[col] || 0) + 1; });
      const min = Math.min(...COMPANY_PALETTE.map((col) => used[col] || 0));
      next[c] = COMPANY_PALETTE.find((col) => (used[col] || 0) === min);
    });
    setCompanyColors(next);
  }, [allCompanies, loading]);

  // 仕事に入れた会社名は、自動で関係先ノートの会社枠にも入る
  useEffect(() => {
    if (loading) return;
    const have = new Set((relations.companies || []).map((c) => (c.name || "").trim()));
    const add = allCompanies.map((n) => n.trim()).filter((n) => n && !have.has(n));
    if (add.length === 0) return;
    setRelations((prev) => ({
      ...prev,
      companies: [...(prev.companies || []), ...add.filter((n, i) => add.indexOf(n) === i).map((n) => ({ id: newRelId(), name: n, what: "", memo: "", people: [], ninkuPresets: [], overtimeRatePresets: [] }))],
    }));
  }, [allCompanies, relations, loading]);

  // ---------- クラウド保存(同期) ----------
  const readSyncMeta = () => {
    try {
      const m = JSON.parse(localStorage.getItem(SYNC_META_KEY) || "null");
      return m && m.uid === userId ? m : { uid: userId, rev: null, dirty: false };
    } catch (e) { return { uid: userId, rev: null, dirty: false }; }
  };
  const saveSyncMeta = (patch) => {
    try {
      const m = { ...readSyncMeta(), ...patch, uid: userId };
      localStorage.setItem(SYNC_META_KEY, JSON.stringify(m));
    } catch (e) { /* 無視 */ }
  };

  const pushToCloud = async (payload) => {
    if (!userId) return;
    setSyncState("syncing");
    try {
      const { data: cur, error: selErr } = await supabase.from("app_data").select("updated_at").eq("user_id", userId).maybeSingle();
      if (selErr) throw selErr;
      if (cur && revRef.current && cur.updated_at !== revRef.current) {
        // 他の端末が先に更新していた
        const { data: full } = await supabase.from("app_data").select("data, updated_at").eq("user_id", userId).maybeSingle();
        setSyncConflict({ remote: full.data, rev: full.updated_at });
        setSyncState("error");
        return;
      }
      const nowIso = new Date().toISOString();
      const { data: saved, error } = await supabase
        .from("app_data")
        .upsert({ user_id: userId, data: JSON.parse(payload), updated_at: nowIso })
        .select("updated_at")
        .single();
      if (error) throw error;
      revRef.current = saved.updated_at;
      lastSyncedRef.current = canonStr(JSON.parse(payload));
      saveSyncMeta({ rev: saved.updated_at, dirty: false });
      setSyncState("ok");
    } catch (e) {
      setSyncState("error");
    }
  };

  useEffect(() => {
    if (loading || !userId) return;
    let cancelled = false;
    (async () => {
      setSyncState("syncing");
      try {
        const { data: remote, error } = await supabase.from("app_data").select("data, updated_at").eq("user_id", userId).maybeSingle();
        if (cancelled) return;
        if (error) {
          setSyncState("unavailable");
          if (!hadLocalRef.current) setTutorialDone(false);
          return;
        }
        const meta = readSyncMeta();
        const localPayload = JSON.stringify(getDataObj());
        if (!remote) {
          syncReadyRef.current = true;
          if (hadLocalRef.current) await pushToCloud(localPayload);
          else { setTutorialDone(false); setSyncState("ok"); }
          return;
        }
        revRef.current = remote.updated_at;
        if (!hadLocalRef.current) {
          applyData(remote.data);
          lastSyncedRef.current = canonStr(remote.data);
          saveSyncMeta({ rev: remote.updated_at, dirty: false });
          syncReadyRef.current = true;
          setSyncState("ok");
          return;
        }
        if (meta.rev === remote.updated_at) {
          syncReadyRef.current = true;
          if (meta.dirty) await pushToCloud(localPayload);
          else { lastSyncedRef.current = canonStr(JSON.parse(localPayload)); setSyncState("ok"); }
          return;
        }
        if (meta.rev && !meta.dirty) {
          applyData(remote.data);
          lastSyncedRef.current = canonStr(remote.data);
          saveSyncMeta({ rev: remote.updated_at, dirty: false });
          syncReadyRef.current = true;
          setSyncState("ok");
          return;
        }
        setSyncConflict({ remote: remote.data, rev: remote.updated_at });
      } catch (e) {
        if (!cancelled) setSyncState("unavailable");
      }
    })();
    return () => { cancelled = true; };
  }, [loading, userId]);

  // アプリに戻ってきた時、別の端末で更新されていたら最新を取り込む
  useEffect(() => {
    if (!userId) return;
    const onVisible = async () => {
      if (document.visibilityState !== "visible" || !syncReadyRef.current || !navigator.onLine) return;
      try {
        const { data: cur, error } = await supabase.from("app_data").select("data, updated_at").eq("user_id", userId).maybeSingle();
        if (error || !cur) return;
        if (cur.updated_at === revRef.current) {
          // クラウドは変わっていない。電波がない間に変えた分があれば送る
          if (readSyncMeta().dirty && latestPayloadRef.current) pushToCloud(latestPayloadRef.current);
          return;
        }
        if (readSyncMeta().dirty) { setSyncConflict({ remote: cur.data, rev: cur.updated_at }); return; }
        revRef.current = cur.updated_at;
        lastSyncedRef.current = canonStr(cur.data);
        applyData(cur.data);
        saveSyncMeta({ rev: cur.updated_at, dirty: false });
      } catch (e) { /* 電波がない時などは何もしない */ }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("online", onVisible); };
  }, [userId]);

  const resolveConflict = async (useCloud) => {
    const c = syncConflict;
    setSyncConflict(null);
    revRef.current = c.rev;
    syncReadyRef.current = true;
    if (useCloud) {
      applyData(c.remote);
      lastSyncedRef.current = canonStr(c.remote);
      saveSyncMeta({ rev: c.rev, dirty: false });
      setSyncState("ok");
    } else {
      await pushToCloud(JSON.stringify(getDataObj()));
    }
  };

  const removeCompany = (name, withJobs) => {
    setCompanies((prev) => prev.filter((x) => x !== name));
    setCompanyColors((prev) => { const n = { ...prev }; delete n[name]; return n; });
    setEntries((prev) => {
      const next = {};
      Object.keys(prev).forEach((k) => {
        const list = (prev[k] || []).filter((j) => !(withJobs && j.company === name)).map((j) => (j.company === name ? { ...j, company: "" } : j));
        if (list.length > 0) next[k] = list;
      });
      return next;
    });
  };
  const resetAllData = () => {
    applyData({ profile, tutorialDone: true, pdfLayout, taxCats, autoOvertime, lockScreen, alwaysTaxEnabled, alwaysTaxRate, askAddRelations });
  };
  const exportData = () => {
    const blob = new Blob([JSON.stringify(getDataObj(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date();
    a.href = url;
    a.download = `genbacho-backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const importData = (text) => {
    const d = JSON.parse(text);
    if (!d || typeof d !== "object" || typeof d.entries !== "object") throw new Error("現場帳のバックアップファイルではありません");
    applyData(d);
  };

  const daysInMonth = new Date(year, month, 0).getDate();
  const firstWeekday = new Date(year, month - 1, 1).getDay();

  // 締め日に合わせた「この月分」の期間(20日締めなら 前月21日〜当月20日)
  const period = invoicePeriod(year, month, profile.closingDay);
  const periodRows = useMemo(() => buildPersonRows(entries, period), [entries, period.start, period.end, taxCats]);
  const periodCompanyTotals = useMemo(() => companyTotals(periodRows), [periodRows]);
  const monthTotal = periodCompanyTotals.reduce((s, [, sm]) => s + sm.total, 0);

  // カレンダー画面の「今月の合計」に出す入金状況バッジ用
  const monthCompaniesForPayment = periodCompanyTotals.map(([c]) => c);
  const paymentKeyForCalendar = (companyName) => `${year}-${month}-${companyName}`;
  const paidCompaniesCount = monthCompaniesForPayment.filter((c) => paymentStatus[paymentKeyForCalendar(c)]).length;
  const paymentBadge =
    monthCompaniesForPayment.length === 0 ? null :
    paidCompaniesCount === monthCompaniesForPayment.length ? { text: "入金済み", color: "#2E7D4F", bg: "rgba(46,125,79,0.85)" } :
    paidCompaniesCount > 0 ? { text: "一部入金済み", color: "#8A6A1E", bg: "rgba(245,166,35,0.85)" } :
    null;
  const toggleSingleCompanyPaidFromCalendar = (e) => {
    if (monthCompaniesForPayment.length !== 1) return; // 複数会社ある月は請求内容画面で個別に管理
    e.stopPropagation();
    const key = paymentKeyForCalendar(monthCompaniesForPayment[0]);
    setPaymentStatus((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const changeMonth = (delta) => {
    let m = month + delta, y = year;
    if (m > 12) { m = 1; y++; }
    if (m < 1) { m = 12; y--; }
    setMonth(m); setYear(y); setPeekDate(null);
  };

  const tapDay = (k) => setPeekDate((prev) => (prev === k ? null : k));

  const openDayJobs = (k) => { setSelectedDate(k); setView("dayJobs"); };
  const openJobDetail = (k, idx) => { setSelectedDate(k); setJumpDetailIdx(idx); setView("dayJobs"); };
  // 日付画面を離れたら、直接詳細を開く指定はリセットしておく(次に別の経路で開いた時に詳細が勝手に出ないように)
  useEffect(() => {
    if (view !== "dayJobs") setJumpDetailIdx(null);
  }, [view]);

  const addJobToDay = (dateKey, job) => {
    setEntries((prev) => {
      const list = prev[dateKey] ? [...prev[dateKey]] : [];
      list.push(job);
      return { ...prev, [dateKey]: sortJobsByTime(list) };
    });
  };
  const updateJobInDay = (dateKey, idx, job) => {
    setEntries((prev) => {
      const list = prev[dateKey] ? [...prev[dateKey]] : [];
      list[idx] = job;
      return { ...prev, [dateKey]: sortJobsByTime(list) };
    });
  };
  const removeJobFromDay = (dateKey, idx) => {
    setEntries((prev) => {
      const list = (prev[dateKey] || []).filter((_, i) => i !== idx);
      return { ...prev, [dateKey]: list };
    });
  };

  const addComboPreset = (job) => {
    const { startTime, endTime, mark, ...rest } = job; // 時間とスタンプはワンタップ登録には入れない
    setComboPresets((prev) => [...prev, { ...rest, id: Date.now() }]);
  };
  const removeComboPreset = (id) => {
    setComboPresets((prev) => prev.filter((p) => p.id !== id));
  };

  if (syncConflict) {
    const info = (d) => {
      const ks = Object.keys((d && d.entries) || {}).filter((k) => (d.entries[k] || []).length > 0).sort();
      return { days: ks.length, last: ks.length ? ks[ks.length - 1] : null };
    };
    let cloudTime = "";
    try { const t = new Date(syncConflict.rev); cloudTime = `${t.getMonth() + 1}月${t.getDate()}日 ${t.getHours()}:${pad(t.getMinutes())}`; } catch (e) { /* 無視 */ }
    return <SyncConflictScreen onChoose={resolveConflict} localInfo={info(getDataObj())} remoteInfo={{ ...info(syncConflict.remote), time: cloudTime }} />;
  }

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", background: "var(--bg)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Loader2 size={28} color="#F5A623" style={{ animation: "spin 1s linear infinite" }} />
        <style>{`@keyframes spin { from { transform: rotate(0deg);} to { transform: rotate(360deg);} }`}</style>
      </div>
    );
  }

  if (view === "dayJobs" && selectedDate) {
    return (
      <DayJobsView
        dateKey={selectedDate}
        initialDetailIdx={jumpDetailIdx}
        onBackToCalendar={() => setView("calendar")}
        jobs={entries[selectedDate] || []}
        comboPresets={comboPresets}
        sitePresets={sitePresets}
        companies={companies}
        ninkuPresets={ninkuPresets}
        onBack={() => { setView("calendar"); setPeekDate(selectedDate); }}
        onAddQuick={(preset) => {
          const { id, ...job } = preset;
          addJobToDay(selectedDate, { ...job });
        }}
        onCreateCombo={addComboPreset}
        onOpenNew={() => { setEditingIndex(null); setPrefillJob(null); setView("jobEdit"); }}
        onOpenEdit={(idx) => { setEditingIndex(idx); setView("jobEdit"); }}
        onRemove={(idx) => removeJobFromDay(selectedDate, idx)}
        onRemoveCombo={removeComboPreset}
        onSetSite={(idx, site) => {
          const jobs = entries[selectedDate] || [];
          if (!jobs[idx]) return;
          updateJobInDay(selectedDate, idx, { ...jobs[idx], site });
        }}
        expenseLabelPresets={expenseLabelPresets}
        setExpenseLabelPresets={setExpenseLabelPresets}
        onUpdateCosts={(idx, patch) => {
          const jobs = entries[selectedDate] || [];
          if (!jobs[idx]) return;
          updateJobInDay(selectedDate, idx, { ...jobs[idx], ...patch });
        }}
        onUpdateExpenses={(idx, expenses) => {
          const jobs = entries[selectedDate] || [];
          if (!jobs[idx]) return;
          updateJobInDay(selectedDate, idx, { ...jobs[idx], expenses });
        }}
        setSitePresets={setSitePresets}
      />
    );
  }

  if (view === "jobEdit" && selectedDate) {
    const jobs = entries[selectedDate] || [];
    const initial = editingIndex !== null ? jobs[editingIndex] : (prefillJob || emptyJob(alwaysTaxEnabled, alwaysTaxRate));
    return (
      <JobDetail
        dateKey={selectedDate}
        job={initial}
        isNew={editingIndex === null}
        autoOvertime={autoOvertime}
        onSave={(jobsArray) => {
          // jobsArray: [本人分, 追加した人の分, ...]
          if (editingIndex !== null) {
            updateJobInDay(selectedDate, editingIndex, jobsArray[0]);
            jobsArray.slice(1).forEach((j) => addJobToDay(selectedDate, j));
          } else {
            jobsArray.forEach((j) => addJobToDay(selectedDate, j));
          }
          setPrefillJob(null);
          setView("dayJobs");
        }}
        onBack={() => { setPrefillJob(null); setView("dayJobs"); }}
        companies={companies}
        setCompanies={setCompanies}
        sitePresets={sitePresets}
        setSitePresets={setSitePresets}
        contactPresets={contactPresets}
        relations={relations}
        setRelations={setRelations}
        askAddRelations={askAddRelations}
        siteAddresses={siteAddresses}
        setSiteAddresses={setSiteAddresses}
        expenseLabelPresets={expenseLabelPresets}
        setExpenseLabelPresets={setExpenseLabelPresets}
        setContactPresets={setContactPresets}
        namePresets={namePresets}
        setNamePresets={setNamePresets}
        timePresets={timePresets}
        setTimePresets={setTimePresets}
        ninkuPresets={ninkuPresets}
        setNinkuPresets={setNinkuPresets}
        overtimeRatePresets={overtimeRatePresets}
        setOvertimeRatePresets={setOvertimeRatePresets}
        onSaveCombo={addComboPreset}
        comboPresets={comboPresets}
        routes={routes}
        setRoutes={setRoutes}
        highwayPresets={highwayPresets}
        setHighwayPresets={setHighwayPresets}
        entries={entries}
      />
    );
  }

  if (view === "invoice") {
    return (
      <InvoiceView
        year={year} month={month} entries={entries}
        onBack={() => setView("calendar")}
        profile={profile} setProfile={setProfile}
        paymentStatus={paymentStatus} setPaymentStatus={setPaymentStatus}
        pdfLayout={pdfLayout}
        onOpenDate={(k) => { setSelectedDate(k); setView("dayJobs"); }}
      />
    );
  }

  if (view === "bulkAdd") {
    return (
      <BulkAddView
        initialYear={year}
        initialMonth={month}
        entries={entries}
        comboPresets={comboPresets}
        sitePresets={sitePresets}
        timePresets={timePresets}
        companies={companies}
        ninkuPresets={ninkuPresets}
        alwaysTaxEnabled={alwaysTaxEnabled}
        alwaysTaxRate={alwaysTaxRate}
        onBack={() => setView("calendar")}
        onApply={(dateKeys, job) => {
          setEntries((prev) => {
            const next = { ...prev };
            dateKeys.forEach((k) => {
              const list = next[k] ? [...next[k]] : [];
              list.push(job);
              next[k] = sortJobsByTime(list);
            });
            return next;
          });
          setView("calendar");
        }}
        onBulkDelete={(dateKeys) => {
          setEntries((prev) => {
            const next = { ...prev };
            dateKeys.forEach((k) => {
              delete next[k];
            });
            return next;
          });
          setView("calendar");
        }}
        onBulkTax={(dateKeys, enabled, rate) => {
          setEntries((prev) => {
            const next = { ...prev };
            dateKeys.forEach((k) => {
              if (!next[k]) return;
              next[k] = next[k].map((j) => ({
                ...j,
                taxEnabled: enabled,
                taxRate: rate,
                extraPeople: (j.extraPeople || []).map((p) => ({ ...p, taxEnabled: enabled, taxRate: rate })),
              }));
            });
            return next;
          });
          setView("calendar");
        }}
      />
    );
  }

  if (view === "history") {
    return (
      <HistoryView
        entries={entries}
        companies={companies}
        sitePresets={sitePresets}
        onBack={() => setView("calendar")}
        onOpenDate={(k) => { setSelectedDate(k); setView("dayJobs"); }}
      />
    );
  }

  if (view === "relations") {
    return (
      <RelationsView
        relations={relations}
        setRelations={setRelations}
        onBack={() => setView("calendar")}
        entries={entries}
        onRemoveCompany={removeCompany}
      />
    );
  }

  if (view === "settings") {
    return (
      <SettingsView
        pdfLayout={pdfLayout}
        setPdfLayout={setPdfLayout}
        alwaysTaxEnabled={alwaysTaxEnabled}
        setAlwaysTaxEnabled={setAlwaysTaxEnabled}
        alwaysTaxRate={alwaysTaxRate}
        setAlwaysTaxRate={setAlwaysTaxRate}
        onBack={() => setView("calendar")}
        askAddRelations={askAddRelations}
        setAskAddRelations={setAskAddRelations}
        onLogout={onLogout}
        onBackToAdmin={onBackToAdmin}
        syncState={syncState}
        onExport={exportData}
        onImport={importData}
        taxCats={taxCats}
        setTaxCats={setTaxCats}
        autoOvertime={autoOvertime}
        setAutoOvertime={setAutoOvertime}
        lockScreen={lockScreen}
        setLockScreen={setLockScreen}
        allCompanies={allCompanies}
        companyColors={companyColors}
        setCompanyColors={setCompanyColors}
        onResetAll={resetAllData}
        userId={userId}
        onShowTutorial={() => { setPeekDate(null); setView("calendar"); setTutorialDone(false); }}
      />
    );
  }


  const peekJobs = peekDate ? (entries[peekDate] || []) : [];
  const peekHasData = peekJobs.length > 0;
  const peekTotal = dayTotal(peekJobs);

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px 16px 40px" }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 4 }}>
          <h1 style={{ color: "var(--accentText)", fontSize: 22, fontWeight: 800, margin: 0, letterSpacing: 0.5 }}>現場帳</h1>
          <button
            onClick={() => setView("relations")}
            style={{ background: "var(--card)", border: "1px solid #F5A623", borderRadius: 10, padding: "6px 10px", color: "var(--accentText)", fontSize: 12, fontWeight: 800, cursor: "pointer" }}
          >
            関係先ノート
          </button>
        </div>
        {!online && (
          <div style={{ display: "flex", alignItems: "center", gap: 5, color: "var(--text3)", fontSize: 11, fontWeight: 700, marginBottom: 6 }}>
            <WifiOff size={12} /> 電波なし：この端末に保存中（電波が戻ったら自動でクラウドに送ります）
          </div>
        )}
        {saveStatus === "error" && (
          <div title={saveError || ""} style={{ color: "var(--red)", fontSize: 11, fontWeight: 600, marginBottom: 8 }}>保存に失敗しました</div>
        )}

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card)", borderRadius: 14, padding: "10px 14px", marginTop: 16, border: "1px solid var(--line)" }}>
          <button onClick={() => changeMonth(-1)} style={iconBtnStyle}><ChevronLeft size={20} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 17, fontWeight: 700 }}>{year}年 {month}月</div>
          <button onClick={() => changeMonth(1)} style={iconBtnStyle}><ChevronRight size={20} color="#F5A623" /></button>
        </div>

        <button
          data-tour="month-total"
          onClick={() => setView("invoice")}
          style={{ marginTop: 12, width: "100%", textAlign: "left", cursor: "pointer", background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 14, padding: "14px 18px", position: "relative" }}
        >
          {paymentBadge && (
            <span
              onClick={toggleSingleCompanyPaidFromCalendar}
              style={{
                position: "absolute", top: 10, right: 14, background: paymentBadge.bg, color: "var(--text)",
                fontSize: 10, fontWeight: 800, borderRadius: 20, padding: "3px 9px",
                cursor: monthCompaniesForPayment.length === 1 ? "pointer" : "default",
              }}
            >
              {paymentBadge.text}
            </span>
          )}
          <div style={{ color: "#3A2A08", fontSize: 12, fontWeight: 700 }}>{period.isMonth ? "今月の合計" : `${month}月分の合計（${period.label}）`}（タップで請求書へ）</div>
          <div style={{ color: "#1C1F26", fontSize: 26, fontWeight: 800 }}>{yen(monthTotal)}</div>
        </button>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(7,minmax(0,1fr))", marginTop: 20, marginBottom: 6 }}>
          {["日", "月", "火", "水", "木", "金", "土"].map((d, i) => (
            <div key={d} style={{ textAlign: "center", fontSize: 11, color: i === 0 ? "var(--red)" : i === 6 ? "var(--blue)" : "var(--text3)", fontWeight: 700 }}>{d}</div>
          ))}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(7,minmax(0,1fr))", gap: 6 }}>
          {Array.from({ length: firstWeekday }).map((_, i) => <div key={"empty" + i} />)}
          {Array.from({ length: daysInMonth }).map((_, i) => {
            const day = i + 1;
            const k = keyOf(year, month, day);
            const jobs = entries[k] || [];
            const hasData = jobs.length > 0;
            const total = dayTotal(jobs);
            const isToday = year === todayObj.getFullYear() && month === todayObj.getMonth() + 1 && day === todayObj.getDate();
            const isPeeking = peekDate === k;
            return (
              <button
                key={day}
                data-tour={isToday || (day === 1 && !(year === todayObj.getFullYear() && month === todayObj.getMonth() + 1)) ? "today" : undefined}
                onClick={() => tapDay(k)}
                style={{
                  minHeight: 48, aspectRatio: "1", borderRadius: 10, width: "100%", minWidth: 0, overflow: "hidden", boxSizing: "border-box",
                  border: isPeeking ? "2px solid #F5A623" : isToday ? "2px solid var(--blue)" : "1px solid var(--line)",
                  background: isPeeking ? "rgba(245,166,35,0.18)" : hasData ? "var(--cellData)" : "var(--card)",
                  display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                  cursor: "pointer", padding: 2, gap: 1, position: "relative",
                }}
              >
                <span style={{ color: isPeeking ? "var(--accentText)" : hasData ? "var(--green)" : "var(--text2)", fontSize: 14, fontWeight: isToday || isPeeking ? 800 : 600, lineHeight: 1.1 }}>{day}</span>
                {hasData && total > 0 && <span style={{ color: isPeeking ? "var(--accentText)" : "var(--green)", fontSize: 11, fontWeight: 800, lineHeight: 1.1, letterSpacing: -0.3, whiteSpace: "nowrap", maxWidth: "100%", overflow: "hidden" }}>{shortYen(total)}</span>}
                {hasData && total === 0 && !jobs.some((j) => j.mark) && <span style={{ color: isPeeking ? "var(--accentText)" : "var(--blue)", fontSize: 10, fontWeight: 800, lineHeight: 1.1, whiteSpace: "nowrap" }}>予定</span>}
                {hasData && (
                  <span style={{ display: "flex", gap: 2, marginTop: 2, justifyContent: "center" }}>
                    {[...new Set(jobs.map((j) => j.company).filter(Boolean))].slice(0, 3).map((c) => <ColorDot key={c} name={c} size={6} />)}
                  </span>
                )}
                {(() => {
                  const marks = [...new Set(jobs.map((j) => j.mark).filter(Boolean))].slice(0, 2);
                  return marks.length > 0 ? <span style={{ position: "absolute", top: 3, left: 3, fontSize: marks.join("").length > 1 ? 10 : 11, lineHeight: 1.25, fontWeight: 800, color: "var(--accentText)", letterSpacing: -0.3, maxWidth: "70%", overflow: "hidden", whiteSpace: "nowrap" }}>{marks.join("")}</span> : null;
                })()}
                {isToday && !hasData && <span style={{ color: "var(--blue)", fontSize: 9, fontWeight: 800, lineHeight: 1 }}>今日</span>}
                {jobs.length > 1 && (
                  <span style={{ position: "absolute", top: 2, right: 2, background: "#F5A623", color: "#1C1F26", fontSize: 9, fontWeight: 800, borderRadius: 6, padding: "0 4px", lineHeight: 1.3 }}>
                    {jobs.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {peekDate && (
          <div style={{ marginTop: 14, background: "var(--card)", border: "1px solid #F5A623", borderRadius: 14, padding: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: peekHasData ? 10 : 0 }}>
              <span style={{ color: "var(--text)", fontSize: 14, fontWeight: 800 }}>{month}月{Number(peekDate.split("-")[2])}日</span>
              <span style={{ color: "var(--accentText)", fontSize: 16, fontWeight: 800 }}>{yen(peekTotal)}</span>
            </div>
            {peekHasData && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
                {peekJobs.map((j, idx) => (
                  <div key={idx} onClick={() => openJobDetail(peekDate, idx)} style={{ background: "var(--bg)", borderRadius: 8, padding: "7px 10px", cursor: "pointer" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <span style={{ color: "var(--text2)", fontSize: 12, display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>{j.company && <ColorDot name={j.company} />}<Stamp mark={j.mark} size={12} />{j.startTime && <span style={{ color: "var(--blue)", fontWeight: 700, flexShrink: 0 }}>{timeLabel(j)}</span>}<span>{j.company || (j.mark ? "" : "未設定")}{j.site ? `　${j.site}` : ""}</span></span>
                      <span style={{ color: "var(--green)", fontSize: 12, fontWeight: 700, flexShrink: 0 }}>{yen(jobTotal(j))}</span>
                    </div>
                    {j.memo && (
                      <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginTop: 4, paddingLeft: 14, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{j.memo}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
            <button
              data-tour="peek-open"
              onClick={() => openDayJobs(peekDate)}
              style={{ width: "100%", background: "#F5A623", border: "none", borderRadius: 10, padding: "10px", color: "#1C1F26", fontSize: 13, fontWeight: 800, cursor: "pointer" }}
            >
              {peekHasData ? "詳しく見る・修正する" : "入力する"}
            </button>

          </div>
        )}

        <button
          onClick={() => setView("bulkAdd")}
          style={{ marginTop: 14, width: "100%", background: "var(--card)", border: "1px dashed #F5A623", borderRadius: 12, padding: "11px", color: "var(--accentText)", fontSize: 13, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
        >
          <Zap size={14} /> まとめて予定を編集する
        </button>
        <button
          onClick={() => setView("history")}
          style={{ marginTop: 8, width: "100%", background: "var(--card)", border: "1px dashed var(--text4)", borderRadius: 12, padding: "11px", color: "var(--text3)", fontSize: 13, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
        >
          <Search size={14} /> 会社ごとの履歴を見る
        </button>
        <button
          data-tour="settings"
          onClick={() => setView("settings")}
          style={{ marginTop: 8, width: "100%", background: "var(--card)", border: "1px dashed var(--text4)", borderRadius: 12, padding: "11px", color: "var(--text3)", fontSize: 13, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
        >
          <Settings size={14} /> 設定
        </button>
        {onBackToAdmin && (
          <button
            onClick={onBackToAdmin}
            style={{ marginTop: 8, width: "100%", background: "var(--greenBg)", border: "none", borderRadius: 12, padding: "11px", color: "var(--green)", fontSize: 13, fontWeight: 800, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
          >
            管理画面に戻る
          </button>
        )}

        <p style={{ color: "var(--text4)", fontSize: 11, textAlign: "center", marginTop: 20 }}>
          日付をタップするとその場で金額を確認できます。1日に複数件の仕事も追加できます。
        </p>
        <p style={{ color: "var(--text4)", fontSize: 11, textAlign: "right", marginTop: 8 }}>
          {APP_VERSION}
        </p>
      </div>

      <style>{`
        *, *::before, *::after { box-sizing: border-box; }
        html, body { width: 100%; overflow-x: hidden; }
        input, textarea, button { max-width: 100%; }
      `}</style>
    </div>
  );
}

function SaveIndicator({ status, error }) {
  const map = {
    idle: { text: "", color: "var(--text4)" },
    saving: { text: "保存中…", color: "var(--text3)" },
    saved: { text: "保存済み", color: "var(--green)" },
    error: { text: "保存に失敗", color: "var(--red)" },
  };
  const s = map[status] || map.idle;
  if (!s.text) return <span />;
  return <span style={{ color: s.color, fontSize: 11, fontWeight: 600 }} title={error || ""}>{s.text}</span>;
}

const iconBtnStyle = { background: "transparent", border: "none", padding: 6, cursor: "pointer", display: "flex" };

// ------------------- その日の仕事一覧画面 -------------------
function DayJobsView({ dateKey, initialDetailIdx, jobs, comboPresets, sitePresets, companies, ninkuPresets, onBack, onBackToCalendar, onAddQuick, onCreateCombo, onOpenNew, onOpenEdit, onRemove, onRemoveCombo, onSetSite, onUpdateExpenses, onUpdateCosts, expenseLabelPresets, setExpenseLabelPresets, setSitePresets }) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const total = dayTotal(jobs);
  const [editingCombos, setEditingCombos] = useState(false);
  const [confirmRemoveIdx, setConfirmRemoveIdx] = useState(null);
  const [confirmRemoveCombo, setConfirmRemoveCombo] = useState(null);
  const [siteQuickIdx, setSiteQuickIdx] = useState(null); // 現場名をワンタップ設定中の仕事のインデックス
  const [showPickJobForSite, setShowPickJobForSite] = useState(false); // 現場を変更する仕事を選ぶ画面
  const [showPickJobForExpense, setShowPickJobForExpense] = useState(false); // 諸経費を編集する仕事を選ぶ画面
  const [expenseQuickIdx, setExpenseQuickIdx] = useState(null); // 諸経費をクイック編集中の仕事のインデックス
  const [showQuickAdd, setShowQuickAdd] = useState(false); // 「ワンタップで追加」の中身を開いてるかどうか
  const [showCreateCombo, setShowCreateCombo] = useState(false);
  const [detailIdx, setDetailIdx] = useState(initialDetailIdx ?? null); // 詳細を大きく表示中の仕事のインデックス
  // 詳細を閉じたら、ホーム(カレンダー)画面に戻る
  const closeDetail = () => {
    setDetailIdx(null);
    if (onBackToCalendar) onBackToCalendar();
  };
  const [newComboCompany, setNewComboCompany] = useState("");
  const [newComboSite, setNewComboSite] = useState("");
  const [newComboNinku, setNewComboNinku] = useState(0);

  const createComboFromScratch = () => {
    if (!newComboCompany) return;
    onCreateCombo({
      company: newComboCompany, site: newComboSite, siteAddress: "", personName: "",
      ninku: Number(newComboNinku), overtimeMode: "manual", overtimeMin: 0, overtimeRatePerHour: 0, overtimeAmount: 0,
      expenses: [], transports: [], highways: [], extraPeople: [], memo: "",
    });
    setShowCreateCombo(false);
    setNewComboCompany("");
    setNewComboSite("");
    setNewComboNinku(0);
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <button data-tour="back-day" onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div>
            <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>{m}月{d}日</div>
            <div style={{ color: "var(--text4)", fontSize: 11 }}>{y}年</div>
          </div>
        </div>

        <div style={{ marginBottom: 18 }}>
          <button
            onClick={() => setShowQuickAdd((v) => !v)}
            style={{
              width: "100%", background: showQuickAdd ? "rgba(245,166,35,0.1)" : "var(--card)",
              border: "1px solid #F5A623", borderRadius: 10,
              color: "var(--accentText)", fontSize: 12, fontWeight: 700, cursor: "pointer", padding: "9px",
              display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
            }}
          >
            <Zap size={13} /> ワンタップで追加{showQuickAdd ? "（閉じる）" : ""}
          </button>

          {showQuickAdd && (
            <div style={{ marginTop: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", marginBottom: 8 }}>
                {comboPresets.length > 0 && (
                  <button
                    onClick={() => setEditingCombos((v) => !v)}
                    style={{
                      background: editingCombos ? "#F5A623" : "var(--card)",
                      border: "1px solid #F5A623",
                      borderRadius: 8,
                      color: editingCombos ? "#1C1F26" : "var(--accentText)",
                      fontSize: 12, fontWeight: 800, cursor: "pointer", padding: "6px 12px",
                      display: "flex", alignItems: "center", gap: 4,
                    }}
                  >
                    <Pencil size={12} />
                    {editingCombos ? "完了" : "編集"}
                  </button>
                )}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {comboPresets.map((p) => (
                  <div key={p.id} style={{ position: "relative" }}>
                    <button
                      onClick={() => (editingCombos ? null : onAddQuick(p))}
                      style={{
                        padding: "10px 14px", borderRadius: 12, border: "1px solid #F5A623",
                        background: "rgba(245,166,35,0.1)", color: "var(--accentText)", fontSize: 12, fontWeight: 700,
                        cursor: editingCombos ? "default" : "pointer", textAlign: "left", display: "flex", flexDirection: "column", gap: 2,
                      }}
                    >
                      <span>{p.company || "会社未設定"}{p.site ? `　${p.site}` : ""}</span>
                      <span style={{ color: "var(--text2)", fontWeight: 500, fontSize: 11 }}>{yen(jobTotal(p))}</span>
                    </button>
                    {editingCombos && (
                      <button
                        onClick={() => setConfirmRemoveCombo(p.id)}
                        style={{
                          position: "absolute", top: -8, right: -8, width: 22, height: 22, borderRadius: 11,
                          background: "var(--red)", border: "2px solid var(--bg)", color: "var(--text)", fontSize: 13, fontWeight: 800,
                          cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0,
                        }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
                {!editingCombos && (
                  <button
                    onClick={() => setShowCreateCombo(true)}
                    style={{
                      padding: "10px 14px", borderRadius: 12, border: "1px dashed #F5A623",
                      background: "var(--card)", color: "var(--accentText)", fontSize: 12, fontWeight: 700,
                      cursor: "pointer", display: "flex", alignItems: "center", gap: 4,
                    }}
                  >
                    <Plus size={14} /> 新規登録
                  </button>
                )}
              </div>
            </div>
          )}

          {jobs.length > 0 && (
            <button
              onClick={() => (jobs.length === 1 ? setExpenseQuickIdx(0) : setShowPickJobForExpense(true))}
              style={{
                marginTop: 8, width: "100%", background: "var(--card)", border: "1px solid #F5A623", borderRadius: 10,
                color: "var(--accentText)", fontSize: 12, fontWeight: 700, cursor: "pointer", padding: "9px",
                display: "flex", alignItems: "center", justifyContent: "center", gap: 6,
              }}
            >
              <Zap size={13} /> 費用・残業を編集する
            </button>
          )}
        </div>

        <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>この日の仕事（{jobs.length}件）</div>

        {jobs.length === 0 ? (
          <div style={{ textAlign: "center", padding: "24px 0", color: "var(--text4)", fontSize: 13 }}>まだ入力がありません</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
            {jobs.map((j, idx) => (
              <div key={idx} style={{ background: "var(--card)", border: "1px solid var(--line)", borderLeft: `5px solid ${companyColor(j.company)}`, borderRadius: 12, padding: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div onClick={() => onOpenEdit(idx)} style={{ background: "none", border: "none", textAlign: "left", flex: 1, cursor: "pointer", padding: 0, minWidth: 0 }}>
                    <div style={{ color: "var(--text)", fontSize: 14, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
                      <Stamp mark={j.mark} />
                      {j.company || (j.mark ? "" : "未設定")}{j.site ? `　${j.site}` : ""}
                      {j.extraPeople && j.extraPeople.length > 0 && (
                        <span style={{ background: "#F5A623", color: "#1C1F26", fontSize: 10, fontWeight: 800, borderRadius: 6, padding: "1px 6px" }}>
                          {j.extraPeople.length + 1}人
                        </span>
                      )}
                    </div>
                    {j.startTime && (
                      <div style={{ color: "var(--blue)", fontSize: 12, fontWeight: 700, marginTop: 2 }}>🕗 {timeLabel(j)}</div>
                    )}
                    {j.memo && (
                      <div style={{ color: "var(--text)", fontSize: 16, fontWeight: 700, marginTop: 6, marginBottom: 2, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{j.memo}</div>
                    )}
                    {(j.personName || (j.extraPeople && j.extraPeople.some((p) => p.name))) && (
                      <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 2 }}>
                        {[j.personName, ...(j.extraPeople || []).map((p) => p.name)].filter(Boolean).join("・")}
                      </div>
                    )}
                    {(j.contactName || j.contactPhone) && (
                      <div style={{ color: "var(--text2)", fontSize: 12, marginTop: 3 }}>担当：{j.contactName || "－"}{j.contactPhone ? `　${j.contactPhone}` : ""}</div>
                    )}
                    {j.siteAddress && (
                      <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>住所：{j.siteAddress}</div>
                    )}
                    <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 2 }}>人工{yen(j.ninku)} ／ 残業{yen(j.overtimeAmount)} ／ 燃料費{yen(transportsTotal(j.transports) + expensesTotal(splitLegacyTransportExpenses(j.expenses).transportLike))} ／ 高速代{yen(highwaysTotal(j.highways))} ／ 諸経費{yen(expensesTotal(splitLegacyTransportExpenses(j.expenses).other))}{totalTax(j) > 0 ? ` ／ 消費税${yen(totalTax(j))}` : ""}</div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ color: "var(--accentText)", fontSize: 14, fontWeight: 800 }}>{yen(jobTotal(j))}</span>
                    <button onClick={() => onOpenEdit(idx)} style={{ background: "none", border: "none", cursor: "pointer", padding: 4 }}>
                      <Pencil size={15} color="var(--text3)" />
                    </button>
                    <button onClick={() => setConfirmRemoveIdx(idx)} style={{ background: "none", border: "none", cursor: "pointer", padding: 4 }}>
                      <Trash2 size={15} color="var(--text4)" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        <button
          data-tour="add-job"
          onClick={onOpenNew}
          style={{ width: "100%", background: "var(--card)", border: "1px dashed #F5A623", borderRadius: 12, padding: "12px", color: "var(--accentText)", fontSize: 13, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
        >
          <Plus size={16} /> 仕事を追加する
        </button>

        <div style={{ marginTop: 18, background: "linear-gradient(135deg,#F5A623,#E8871E)", borderRadius: 14, padding: "14px 18px" }}>
          <div style={{ color: "#3A2A08", fontSize: 12, fontWeight: 700 }}>この日の合計</div>
          <div style={{ color: "#1C1F26", fontSize: 24, fontWeight: 800 }}>{yen(total)}</div>
        </div>
      </div>

      {confirmRemoveIdx !== null && (
        <Modal onClose={() => setConfirmRemoveIdx(null)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>この仕事を削除しますか？</div>
          <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 16 }}>
            {jobs[confirmRemoveIdx]?.company || "未設定"}（{yen(jobTotal(jobs[confirmRemoveIdx] || {}))}）
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmRemoveIdx(null)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
            <button
              onClick={() => { onRemove(confirmRemoveIdx); setConfirmRemoveIdx(null); }}
              style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}
            >
              削除する
            </button>
          </div>
        </Modal>
      )}

      {detailIdx !== null && jobs[detailIdx] && (
        <div onClick={closeDetail} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 60, overflowY: "auto", padding: "24px 14px" }}>
          <div onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520, margin: "0 auto", background: "var(--card)", borderRadius: 18, padding: "22px 20px 30px", border: "1px solid #F5A623", position: "relative" }}>
            <button onClick={closeDetail} style={{ position: "absolute", top: 14, right: 14, background: "none", border: "none", cursor: "pointer" }}>
              <X size={24} color="var(--text3)" />
            </button>
            <div style={{ color: "var(--accentText)", fontSize: 14, fontWeight: 800 }}>{y}/{m}/{d} の仕事</div>
            <div style={{ color: "var(--text)", fontSize: 26, fontWeight: 800, marginTop: 10, lineHeight: 1.4, display: "flex", alignItems: "center", gap: 8 }}><Stamp mark={jobs[detailIdx].mark} size={20} />{jobs[detailIdx].company || (jobs[detailIdx].mark ? "" : "未設定")}</div>

            {(() => {
              const dj = jobs[detailIdx];
              const people = [dj.personName, ...(dj.extraPeople || []).map((p) => p.name)].filter(Boolean);
              const label = { color: "var(--text3)", fontSize: 13, fontWeight: 700 };
              const block = { marginTop: 18, borderTop: "1px solid var(--line)", paddingTop: 14 };
              const nothing = !dj.startTime && !dj.site && !dj.contactName && !dj.contactPhone && !dj.siteAddress && !dj.memo;
              return (
                <>
                  <div style={{ marginTop: 14, background: "var(--bg)", borderRadius: 12, padding: "12px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700 }}>この仕事の金額{(dj.extraPeople || []).length > 0 ? `（${(dj.extraPeople || []).length + 1}人分）` : ""}</div>
                      {people.length > 0 && <div style={{ color: "var(--text2)", fontSize: 12, marginTop: 2 }}>{people.join("・")}</div>}
                    </div>
                    <div style={{ color: "var(--accentText)", fontSize: 24, fontWeight: 800 }}>{yen(jobTotal(dj))}</div>
                  </div>
                  {dj.startTime && (
                    <div style={block}>
                      <div style={label}>時間</div>
                      <div style={{ color: "var(--blue)", fontSize: 24, fontWeight: 800, marginTop: 4 }}>{timeLabel(dj)}</div>
                    </div>
                  )}
                  {dj.site && (
                    <div style={block}>
                      <div style={label}>現場名</div>
                      <div style={{ color: "var(--text)", fontSize: 20, fontWeight: 700, marginTop: 4, lineHeight: 1.5 }}>{dj.site}</div>
                    </div>
                  )}
                  {(dj.contactName || dj.contactPhone) && (
                    <div style={block}>
                      <div style={label}>担当者</div>
                      {dj.contactName && <div style={{ color: "var(--text)", fontSize: 20, fontWeight: 700, marginTop: 4 }}>{dj.contactName}</div>}
                      {dj.contactPhone && (
                        <a href={`tel:${dj.contactPhone.replace(/[^0-9+]/g, "")}`} style={{ color: "var(--green)", fontSize: 24, fontWeight: 800, textDecoration: "none", display: "inline-block", marginTop: 4 }}>
                          {dj.contactPhone}
                          <div style={{ color: "var(--green)", fontSize: 13, fontWeight: 700, marginTop: 2 }}>📞 タップで発信</div>
                        </a>
                      )}
                    </div>
                  )}
                  {dj.siteAddress && (
                    <div style={block}>
                      <div style={label}>住所</div>
                      <a
                        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dj.siteAddress)}`}
                        target="_blank" rel="noopener noreferrer"
                        style={{ display: "block", color: "var(--text)", fontSize: 18, marginTop: 4, lineHeight: 1.6, whiteSpace: "pre-wrap", textDecoration: "underline", textDecorationColor: "var(--green)" }}
                      >
                        {dj.siteAddress}
                        <div style={{ color: "var(--green)", fontSize: 13, fontWeight: 700, marginTop: 4, textDecoration: "none" }}>📍 タップでGoogleマップを開く</div>
                      </a>
                    </div>
                  )}
                  {dj.memo && (
                    <div style={block}>
                      <div style={label}>内容メモ</div>
                      <div style={{ color: "var(--text)", fontSize: 17, marginTop: 4, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{dj.memo}</div>
                    </div>
                  )}
                  {nothing && (
                    <div style={{ marginTop: 16, color: "var(--text4)", fontSize: 12, lineHeight: 1.6 }}>時間・現場名・担当者・住所・メモは、編集画面から入れておくとここに大きく出ます。</div>
                  )}
                </>
              );
            })()}

            <button
              onClick={() => { const i = detailIdx; setDetailIdx(null); onOpenEdit(i); }}
              style={{ marginTop: 26, width: "100%", background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 12, padding: "14px 0", color: "#1C1F26", fontWeight: 800, fontSize: 15, cursor: "pointer" }}
            >
              この仕事を編集する
            </button>
          </div>
        </div>
      )}

      {confirmRemoveCombo !== null && (
        <Modal onClose={() => setConfirmRemoveCombo(null)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 16 }}>このワンタップボタンを削除しますか？</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmRemoveCombo(null)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
            <button
              onClick={() => { onRemoveCombo(confirmRemoveCombo); setConfirmRemoveCombo(null); }}
              style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}
            >
              削除する
            </button>
          </div>
        </Modal>
      )}

      {siteQuickIdx !== null && (
        <SitePickModal
          sitePresets={sitePresets}
          setSitePresets={setSitePresets}
          onPick={(s) => { onSetSite(siteQuickIdx, s); setSiteQuickIdx(null); }}
          onClose={() => setSiteQuickIdx(null)}
        />
      )}

      {showPickJobForSite && (
        <Modal onClose={() => setShowPickJobForSite(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>どの仕事の現場を変えますか？</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {jobs.map((j, idx) => (
              <button
                key={idx}
                onClick={() => { setShowPickJobForSite(false); setSiteQuickIdx(idx); }}
                style={{
                  width: "100%", textAlign: "left", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10,
                  padding: "10px 12px", color: "var(--text)", fontSize: 13, cursor: "pointer",
                }}
              >
                {j.company || "未設定"}{j.site ? `　${j.site}` : ""}
                {j.personName ? `（${j.personName}）` : ""}
              </button>
            ))}
          </div>
        </Modal>
      )}

      {showPickJobForExpense && (
        <Modal onClose={() => setShowPickJobForExpense(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>どの仕事の費用・残業を編集しますか？</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {jobs.map((j, idx) => (
              <button
                key={idx}
                onClick={() => { setShowPickJobForExpense(false); setExpenseQuickIdx(idx); }}
                style={{
                  width: "100%", textAlign: "left", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10,
                  padding: "10px 12px", color: "var(--text)", fontSize: 13, cursor: "pointer",
                }}
              >
                {j.company || "未設定"}{j.site ? `　${j.site}` : ""}
                {j.personName ? `（${j.personName}）` : ""}
              </button>
            ))}
          </div>
        </Modal>
      )}

      {expenseQuickIdx !== null && jobs[expenseQuickIdx] && (
        <QuickCostModal
          job={jobs[expenseQuickIdx]}
          expenseLabelPresets={expenseLabelPresets}
          setExpenseLabelPresets={setExpenseLabelPresets}
          onClose={() => setExpenseQuickIdx(null)}
          onSave={(patch) => { onUpdateCosts(expenseQuickIdx, patch); setExpenseQuickIdx(null); }}
        />
      )}

      {showCreateCombo && (
        <Modal onClose={() => setShowCreateCombo(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 12 }}>ワンタップ登録を新規作成</div>

          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 6 }}>会社</div>
          <RecentPresetChips
            items={companies}
            renderItem={(c) => (
              <Chip key={c} active={newComboCompany === c} onClick={() => setNewComboCompany(c)}>{c}</Chip>
            )}
          />
          <div style={{ marginTop: 8 }}>
            <input value={newComboCompany} onChange={(e) => setNewComboCompany(e.target.value)} placeholder="会社名を直接入力" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          </div>

          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 14, marginBottom: 6 }}>現場名（任意）</div>
          <RecentPresetChips
            items={sitePresets}
            renderItem={(s) => (
              <Chip key={s} active={newComboSite === s} onClick={() => setNewComboSite(s)}>{s}</Chip>
            )}
          />
          <div style={{ marginTop: 8 }}>
            <input value={newComboSite} onChange={(e) => setNewComboSite(e.target.value)} placeholder="現場名を直接入力" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          </div>

          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 14, marginBottom: 6 }}>人工</div>
          <RecentPresetChips
            items={ninkuPresets}
            renderItem={(v) => (
              <Chip key={v} active={Number(newComboNinku) === v} onClick={() => setNewComboNinku(v)}>{yen(v)}</Chip>
            )}
          />
          <div style={{ marginTop: 8 }}>
            <input type="text" inputMode="numeric" value={newComboNinku === 0 ? "" : String(newComboNinku)} onChange={(e) => setNewComboNinku(e.target.value.replace(/[^0-9]/g, ""))} placeholder="金額を直接入力" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          </div>

          <p style={{ color: "var(--text4)", fontSize: 11, marginTop: 10 }}>残業代・交通費など詳しい内容は、登録後に一度使ってから通常の入力画面で調整できます。</p>

          <button onClick={createComboFromScratch} style={modalBtnStyle}>登録する</button>
        </Modal>
      )}
    </div>
  );
}

// ------------------- 1件分の入力/編集画面 -------------------
// ------------------- 現場を選ぶ/手入力するモーダル(プリセットが無くても使える) -------------------
function QuickExpenseModal({ job, onClose, onSave }) {
  const [expenses, setExpenses] = useState(job.expenses && job.expenses.length ? job.expenses : []);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const addQuick = (label) => setExpenses((prev) => [...prev, { id: Date.now() + Math.random(), label, amount: 0 }]);
  const updateLabel = (id, label) => setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, label } : e)));
  const updateAmount = (id, amountStr) => setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, amount: Number(amountStr.replace(/[^0-9]/g, "") || 0) } : e)));
  const removeExpense = (id) => setExpenses((prev) => prev.filter((e) => e.id !== id));

  return (
    <Modal onClose={onClose}>
      <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 4 }}>諸経費を編集</div>
      <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10 }}>
        {job.company || "未設定"}{job.site ? `　${job.site}` : ""}
      </div>

      <ChipRow>
        {EXPENSE_LABEL_PRESETS.map((label) => (
          <Chip key={label} onClick={() => addQuick(label)}>{label}</Chip>
        ))}
        <Chip onClick={() => addQuick("")} isAdd><Plus size={14} /> その他</Chip>
      </ChipRow>

      {expenses.length > 0 && (
        <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          {expenses.map((e) => (
            <div key={e.id} style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 10px", flexWrap: "wrap" }}>
              <input
                value={e.label}
                onChange={(ev) => updateLabel(e.id, ev.target.value)}
                placeholder="項目名"
                style={{ ...inputStyle, flex: "1 1 80px", minWidth: 0, background: "transparent", border: "none", padding: "2px 0" }}
              />
              <input
                type="text" inputMode="numeric" placeholder="0"
                value={e.amount === 0 ? "" : String(e.amount)}
                onChange={(ev) => updateAmount(e.id, ev.target.value)}
                style={{ ...inputStyle, width: 80, flexShrink: 0, boxSizing: "border-box", textAlign: "right" }}
              />
              <span style={{ color: "var(--text3)", fontSize: 11 }}>円</span>
              <button onClick={() => setConfirmDeleteId(e.id)} style={{ background: "none", border: "none", cursor: "pointer", padding: 2 }}>
                <Trash2 size={14} color="var(--text3)" />
              </button>
            </div>
          ))}
          <div style={{ color: "var(--green)", fontSize: 12, fontWeight: 700, textAlign: "right" }}>小計 {yen(expensesTotal(expenses))}</div>
        </div>
      )}

      <button onClick={() => onSave(expenses)} style={modalBtnStyle}>この内容で保存する</button>

      {confirmDeleteId !== null && (
        <Modal onClose={() => setConfirmDeleteId(null)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>削除しますか？</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmDeleteId(null)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
            <button
              onClick={() => { removeExpense(confirmDeleteId); setConfirmDeleteId(null); }}
              style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}
            >
              削除する
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

// ------------------- 費用・残業をまとめて編集する画面(残業代・燃料費・諸経費) -------------------
// 最初は閉じていて、タップした時だけ中身(入力欄)が開く折りたたみ枠
// 残業時間をワンタップで入れるボタン(分で保存)
const OT_QUICK = [[30, "30分"], [60, "1時間"], [90, "1.5時間"], [120, "2時間"], [180, "3時間"]];
function OvertimeQuickChips({ minStr, onPick }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
      {OT_QUICK.map(([v, l]) => (
        <button
          key={v}
          onClick={() => onPick(Number(minStr || 0) === v ? "" : String(v))}
          style={{ padding: "7px 11px", borderRadius: 16, fontSize: 13, fontWeight: 700, cursor: "pointer", border: Number(minStr || 0) === v ? "1.5px solid #F5A623" : "1px solid var(--line)", background: Number(minStr || 0) === v ? "rgba(245,166,35,0.15)" : "var(--bg)", color: Number(minStr || 0) === v ? "var(--accentText)" : "var(--text2)" }}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function FoldSection({ title, summary, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ marginTop: 10 }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "9px 12px", color: "var(--text2)", fontWeight: 800, fontSize: 13, cursor: "pointer" }}
      >
        <span>{title}</span>
        <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--green)", fontSize: 12, fontWeight: 700 }}>
          {summary}
          {open ? <ChevronUp size={16} color="#F5A623" /> : <ChevronDown size={16} color="var(--text3)" />}
        </span>
      </button>
      {open && <div style={{ marginTop: 8 }}>{children}</div>}
    </div>
  );
}

function QuickCostModal({ job, onClose, onSave, expenseLabelPresets, setExpenseLabelPresets }) {
  const [expenses, setExpenses] = useState(job.expenses && job.expenses.length ? job.expenses : []);
  const [transports, setTransports] = useState(job.transports && job.transports.length ? job.transports : []);
  const [otMode, setOtMode] = useState(job.overtimeMode || "time");
  const [otMin, setOtMin] = useState(job.overtimeMin ? String(job.overtimeMin) : "");
  const [otRate, setOtRate] = useState(job.overtimeRatePerHour ? String(job.overtimeRatePerHour) : "");
  const [otManual, setOtManual] = useState(job.overtimeAmount ? String(job.overtimeAmount) : "");

  const digits = (s) => s.replace(/[^0-9]/g, "");
  const otAmount = otMode === "time" ? Math.round((Number(otMin || 0) / 60) * Number(otRate || 0)) : Number(otManual || 0);

  const addExpense = (label) => setExpenses((prev) => [...prev, { id: Date.now() + Math.random(), label, amount: 0 }]);
  const updExpense = (id, patch) => setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  const delExpense = (id) => setExpenses((prev) => prev.filter((e) => e.id !== id));
  const addTransport = () => setTransports((prev) => [...prev, { ...emptyTransport(), id: Date.now() + Math.random() }]);
  const updTransport = (id, patch) => setTransports((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const delTransport = (id) => setTransports((prev) => prev.filter((t) => t.id !== id));
  const [highways, setHighways] = useState(job.highways && job.highways.length ? job.highways : []);
  const addHighway = () => setHighways((prev) => [...prev, { ...emptyHighway(), id: Date.now() + Math.random() }]);
  const updHighway = (id, patch) => setHighways((prev) => prev.map((h) => (h.id === id ? { ...h, ...patch } : h)));
  const delHighway = (id) => setHighways((prev) => prev.filter((h) => h.id !== id));

  const save = () => onSave({
    overtimeMode: otMode,
    overtimeMin: Number(otMin || 0),
    overtimeRatePerHour: Number(otRate || 0),
    overtimeAmount: otAmount,
    expenses,
    transports,
    highways,
  });

  const title = (t) => <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 800, margin: "18px 0 8px" }}>{t}</div>;
  const box = { background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 10px", marginBottom: 8, display: "flex", flexDirection: "column", gap: 6 };
  const numInput = { ...inputStyle, flex: 1, minWidth: 0, boxSizing: "border-box" };
  const addBtn = { width: "100%", padding: "10px", borderRadius: 10, border: "1px dashed #F5A623", background: "var(--card)", color: "var(--accentText)", fontWeight: 800, fontSize: 13, cursor: "pointer" };

  return (
    <Modal onClose={onClose}>
      <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 2 }}>費用・残業を編集</div>
      <div style={{ color: "var(--text3)", fontSize: 11 }}>{job.company || "未設定"}{job.site ? `　${job.site}` : ""}</div>

      <FoldSection title="残業代" summary={yen(otAmount)}>
      <ChipRow>
        <Chip active={otMode === "time"} onClick={() => setOtMode("time")}>時間で計算</Chip>
        <Chip active={otMode === "manual"} onClick={() => setOtMode("manual")}>金額を直接入力</Chip>
      </ChipRow>
      {otMode === "time" && <OvertimeQuickChips minStr={otMin} onPick={setOtMin} />}
      {otMode === "time" ? (
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <input type="text" inputMode="numeric" placeholder="残業（分）" value={otMin} onChange={(e) => setOtMin(digits(e.target.value))} style={numInput} />
          <input type="text" inputMode="numeric" placeholder="時給" value={otRate} onChange={(e) => setOtRate(digits(e.target.value))} style={numInput} />
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <input type="text" inputMode="numeric" placeholder="残業代の金額" value={otManual} onChange={(e) => setOtManual(digits(e.target.value))} style={{ ...numInput, width: "100%" }} />
        </div>
      )}
      <div style={{ color: "var(--green)", fontSize: 12, fontWeight: 700, textAlign: "right", marginTop: 6 }}>残業代 {yen(otAmount)}</div>
      </FoldSection>

      <FoldSection title="燃料費" summary={`${transports.length}件 ・ ${yen(transportsTotal(transports))}`}>
      {transports.map((t) => (
        <div key={t.id} style={box}>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input value={t.memo || ""} onChange={(e) => updTransport(t.id, { memo: e.target.value })} placeholder="区間（例: 本社→現場）" style={numInput} />
            <button onClick={() => delTransport(t.id)} style={relSmallBtn}><Trash2 size={15} color="var(--text3)" /></button>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="text" inputMode="decimal" placeholder="距離" value={t.km || ""} onChange={(e) => updTransport(t.id, { km: e.target.value.replace(/[^0-9.]/g, "") })} style={{ ...numInput, flex: "0 0 80px" }} />
            <span style={{ color: "var(--text3)", fontSize: 12 }}>km ×</span>
            <input type="text" inputMode="numeric" placeholder="単価" value={t.ratePerKm || ""} onChange={(e) => updTransport(t.id, { ratePerKm: digits(e.target.value) })} style={{ ...numInput, flex: "0 0 80px" }} />
            <span style={{ color: "var(--text3)", fontSize: 12 }}>円</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <Chip active={!!t.roundTripKm} onClick={() => updTransport(t.id, { roundTripKm: !t.roundTripKm })}>往復</Chip>
            <span style={{ color: "var(--green)", fontSize: 12, fontWeight: 700 }}>{yen(transportItemTotal(t))}</span>
          </div>
        </div>
      ))}
      <button onClick={addTransport} style={addBtn}>＋ 燃料費を追加</button>
      {transports.length > 0 && (
        <div style={{ color: "var(--green)", fontSize: 12, fontWeight: 700, textAlign: "right", marginTop: 6 }}>燃料費 小計 {yen(transportsTotal(transports))}</div>
      )}
      </FoldSection>

      <FoldSection title="高速代" summary={`${highways.length}件 ・ ${yen(highwaysTotal(highways))}`}>
      {highways.map((h) => (
        <div key={h.id} style={box}>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input value={h.fromIC || ""} onChange={(e) => updHighway(h.id, { fromIC: e.target.value })} placeholder="〇〇" style={{ ...numInput, flex: "1 1 60px" }} />
            <span style={{ color: "var(--text3)", fontSize: 12 }}>IC〜</span>
            <input value={h.toIC || ""} onChange={(e) => updHighway(h.id, { toIC: e.target.value })} placeholder="〇〇" style={{ ...numInput, flex: "1 1 60px" }} />
            <span style={{ color: "var(--text3)", fontSize: 12 }}>IC</span>
            <button onClick={() => delHighway(h.id)} style={relSmallBtn}><Trash2 size={15} color="var(--text3)" /></button>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="text" inputMode="numeric" placeholder="片道の金額" value={h.amount || ""} onChange={(e) => updHighway(h.id, { amount: digits(e.target.value) })} style={numInput} />
            <Chip active={!!h.roundTrip} onClick={() => updHighway(h.id, { roundTrip: !h.roundTrip })}>往復</Chip>
            <span style={{ color: "var(--green)", fontSize: 12, fontWeight: 700 }}>{yen(highwayItemTotal(h))}</span>
          </div>
        </div>
      ))}
      <button onClick={addHighway} style={addBtn}>＋ 高速代を追加</button>
      </FoldSection>

      <FoldSection title="諸経費" summary={`${expenses.length}件 ・ ${yen(expensesTotal(expenses))}`}>
      <ChipRow>
        {expenseLabelPresets.map((label) => (
          <Chip key={label} onClick={() => addExpense(label)}>{label}</Chip>
        ))}
        <Chip onClick={() => addExpense("")} isAdd><Plus size={14} /> その他</Chip>
      </ChipRow>
      {expenses.map((e) => (
        <div key={e.id} style={{ marginTop: 8 }}>
        <div style={{ ...box, flexDirection: "row", alignItems: "center", marginBottom: 0 }}>
          <input value={e.label} onChange={(ev) => updExpense(e.id, { label: ev.target.value })} placeholder="項目名" style={numInput} />
          <input
            type="text" inputMode="numeric" placeholder="0"
            value={e.amount === 0 ? "" : String(e.amount)}
            onChange={(ev) => updExpense(e.id, { amount: Number(digits(ev.target.value) || 0) })}
            style={{ ...inputStyle, width: 90, flexShrink: 0, boxSizing: "border-box", textAlign: "right" }}
          />
          <span style={{ color: "var(--text3)", fontSize: 11 }}>円</span>
          <button onClick={() => delExpense(e.id)} style={relSmallBtn}><Trash2 size={15} color="var(--text3)" /></button>
        </div>
        {e.label.trim() && !expenseLabelPresets.includes(e.label.trim()) && (
          <button
            onClick={() => setExpenseLabelPresets([...expenseLabelPresets, e.label.trim()])}
            style={{ background: "none", border: "none", color: "var(--accentText)", fontSize: 11, fontWeight: 700, cursor: "pointer", padding: "4px 0" }}
          >
            ＋「{e.label.trim()}」を諸経費のプリセットに登録
          </button>
        )}
        </div>
      ))}
      {expenses.length > 0 && (
        <div style={{ color: "var(--green)", fontSize: 12, fontWeight: 700, textAlign: "right", marginTop: 6 }}>諸経費 小計 {yen(expensesTotal(expenses))}</div>
      )}
      </FoldSection>

      <button onClick={save} style={{ ...modalBtnStyle, marginTop: 18 }}>この内容で保存する</button>
    </Modal>
  );
}

function SitePickModal({ sitePresets, setSitePresets, onPick, onClose }) {
  const [text, setText] = useState("");
  return (
    <Modal onClose={onClose}>
      <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>現場を選ぶ</div>
      {sitePresets.length > 0 ? (
        <RecentPresetChips
          items={sitePresets}
          renderItem={(s) => (
            <Chip key={s} onClick={() => onPick(s)}>{s}</Chip>
          )}
        />
      ) : (
        <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 8 }}>まだ現場名のプリセットがありません。下に直接入力できます。</div>
      )}
      <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 6 }}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="現場名を直接入力"
          style={{ ...inputStyle, flex: 1, minWidth: 0, boxSizing: "border-box" }}
        />
      </div>
      <button
        onClick={() => {
          if (!text.trim()) return;
          if (!sitePresets.includes(text.trim())) setSitePresets((prev) => [...prev, text.trim()]);
          onPick(text.trim());
        }}
        style={modalBtnStyle}
      >
        この現場名にする
      </button>
    </Modal>
  );
}

function JobDetail({ dateKey, job, isNew, autoOvertime, onSave, onBack, expenseLabelPresets, setExpenseLabelPresets, relations, setRelations, askAddRelations, siteAddresses, setSiteAddresses, companies, setCompanies, sitePresets, setSitePresets, contactPresets, setContactPresets, namePresets, setNamePresets, timePresets = [], setTimePresets, ninkuPresets, setNinkuPresets, overtimeRatePresets, setOvertimeRatePresets, onSaveCombo, comboPresets, routes, setRoutes, highwayPresets, setHighwayPresets, entries }) {
  const [company, setCompany] = useState(job.company || "");
  const [site, setSite] = useState(job.site || "");
  const [startTime, setStartTime] = useState(job.startTime || "");
  const [mark, setMark] = useState(job.mark || "");
  const [endTime, setEndTime] = useState(job.endTime || "");
  const [autoOtNote, setAutoOtNote] = useState("");
  const [siteAddress, setSiteAddress] = useState(job.siteAddress || "");
  const [contactName, setContactName] = useState(job.contactName || "");
  const [contactPhone, setContactPhone] = useState(job.contactPhone || "");
  const [editingContacts, setEditingContacts] = useState(false);
  // 担当者の候補：入力中の会社の担当者（会社枠）＋ 個人枠の人
  const relatedCompany = ((relations && relations.companies) || []).find((c) => c.name === company.trim());
  const contactOptions = [
    ...((relatedCompany && relatedCompany.people) || []).map((p) => ({ key: "c" + p.id, name: p.name || "", phone: p.phone || "" })),
    ...((relations && relations.persons) || []).map((p) => ({ key: "p" + p.id, name: p.name || "", phone: p.phone || "" })),
  ].filter((c) => c.name || c.phone);
  // 担当者を関係先ノートに追加する(会社が関係先ノートにあればその会社の担当者、なければ個人枠)
  const registerContactToRelations = () => {
    const name = contactName.trim();
    const phone = contactPhone.trim();
    if (!name && !phone) return;
    const person = { id: newRelId(), name, phone, role: "", memo: "" };
    if (relatedCompany) {
      setRelations((prev) => ({
        ...prev,
        companies: (prev.companies || []).map((c) => (c.id === relatedCompany.id ? { ...c, people: [...(c.people || []), person] } : c)),
      }));
    } else {
      setRelations((prev) => ({ ...prev, persons: [...(prev.persons || []), person] }));
    }
  };
  // 現場名の候補を選ぶと、覚えてある住所もセットで入る
  const pickSite = (s) => {
    setSite(s);
    if (siteAddresses && siteAddresses[s]) setSiteAddress(siteAddresses[s]);
  };
  const registerContactPreset = () => {
    const name = contactName.trim();
    const phone = contactPhone.trim();
    if (!name && !phone) return;
    if ((contactPresets || []).some((c) => c.name === name && c.phone === phone)) return;
    setContactPresets([...(contactPresets || []), { name, phone }]);
  };
  const [personName, setPersonName] = useState(job.personName || (isNew && namePresets.length > 0 ? namePresets[0] : ""));
  const [ninku, setNinku] = useState(job.ninku || 0);
  const [overtimeMode, setOvertimeMode] = useState(job.overtimeMode || "time");
  const [overtimeMinStr, setOvertimeMinStr] = useState(job.overtimeMin ? String(job.overtimeMin) : "");
  const [overtimeRateStr, setOvertimeRateStr] = useState(job.overtimeRatePerHour ? String(job.overtimeRatePerHour) : (overtimeRatePresets.length > 0 ? String(overtimeRatePresets[0]) : "2500"));
  const [overtimeManual, setOvertimeManual] = useState(job.overtimeAmount || 0);
  const [expenses, setExpenses] = useState(job.expenses && job.expenses.length ? job.expenses : []);
  const [transports, setTransports] = useState(job.transports && job.transports.length ? job.transports : []);
  const [highways, setHighways] = useState(job.highways && job.highways.length ? job.highways : []);
  const [memo, setMemo] = useState(job.memo || "");

  const [taxEnabled, setTaxEnabled] = useState(!!job.taxEnabled);
  const [taxRateStr, setTaxRateStr] = useState(job.taxRate ? String(job.taxRate) : "10");

  // ---- 同じ現場でもう1人分(コンパクトな追加ブロック。保存時は1つの記録にまとめられる) ----
  const [extraPeople, setExtraPeople] = useState(
    (job.extraPeople || []).map((p) => ({
      id: Date.now() + Math.random(),
      name: p.name || "",
      ninku: p.ninku || 0,
      overtimeMode: p.overtimeMode || "manual",
      overtimeMinStr: p.overtimeMin ? String(p.overtimeMin) : "",
      overtimeRateStr: p.overtimeRatePerHour ? String(p.overtimeRatePerHour) : (overtimeRatePresets.length > 0 ? String(overtimeRatePresets[0]) : "2500"),
      overtimeManual: p.overtimeAmount || 0,
      transports: p.transports || [],
      highways: p.highways || [],
      expenses: p.expenses || [],
      taxEnabled: !!p.taxEnabled,
      taxRateStr: p.taxRate ? String(p.taxRate) : "10",
    }))
  );
  const addPerson = () => {
    setExtraPeople((prev) => [...prev, {
      id: Date.now() + Math.random(), name: "", ninku: 0,
      overtimeMode: "time", overtimeMinStr: "", overtimeRateStr: (overtimeRatePresets.length > 0 ? String(overtimeRatePresets[0]) : "2500"), overtimeManual: 0,
      transports: [], highways: [], expenses: [],
      taxEnabled, taxRateStr, // 本体で今設定してる消費税の状態をそのまま引き継ぐ
    }]);
  };
  const removePerson = (id) => setExtraPeople((prev) => prev.filter((p) => p.id !== id));
  const updatePerson = (id, patch) => setExtraPeople((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const personOvertimeAmount = (p) =>
    p.overtimeMode === "time"
      ? Math.round((Number(p.overtimeMinStr || 0) / 60) * Number(p.overtimeRateStr || 0))
      : Number(p.overtimeManual || 0);

  const addPersonTransport = (personId, memo, km) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, transports: [...p.transports, { ...emptyTransport(), id: Date.now() + Math.random(), memo: memo || "", km: km !== undefined ? String(km) : "" }] } : p)));
  };
  const updatePersonTransport = (personId, transportId, patch) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, transports: p.transports.map((t) => (t.id === transportId ? { ...t, ...patch } : t)) } : p)));
  };
  const removePersonTransport = (personId, transportId) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, transports: p.transports.filter((t) => t.id !== transportId) } : p)));
  };

  const addPersonHighway = (personId, fromIC, toIC, amount) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, highways: [...p.highways, { ...emptyHighway(), id: Date.now() + Math.random(), fromIC: fromIC || "", toIC: toIC || "", amount: amount !== undefined ? String(amount) : "" }] } : p)));
  };
  const updatePersonHighway = (personId, highwayId, patch) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, highways: p.highways.map((h) => (h.id === highwayId ? { ...h, ...patch } : h)) } : p)));
  };
  const removePersonHighway = (personId, highwayId) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, highways: p.highways.filter((h) => h.id !== highwayId) } : p)));
  };

  const addPersonExpense = (id, label) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === id ? { ...p, expenses: [...p.expenses, { id: Date.now() + Math.random(), label, amount: 0 }] } : p)));
  };
  const updatePersonExpense = (personId, expId, patch) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, expenses: p.expenses.map((e) => (e.id === expId ? { ...e, ...patch } : e)) } : p)));
  };
  const removePersonExpense = (personId, expId) => {
    setExtraPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, expenses: p.expenses.filter((e) => e.id !== expId) } : p)));
  };
  const personTotal = (p) => Number(p.ninku || 0) + personOvertimeAmount(p) + transportsTotal(p.transports) + highwaysTotal(p.highways) + expensesTotal(p.expenses) + personTaxAmount(p);
  const personTaxAmount = (p) => totalTax({ ninku: Number(p.ninku || 0), overtimeAmount: personOvertimeAmount(p), expenses: p.expenses, transports: p.transports, highways: p.highways, taxEnabled: p.taxEnabled, taxRate: Number(p.taxRateStr || 0) });

  // 追加の人の「+その他」諸経費モーダル用(nullなら非表示、値があれば対象の人のID)
  const [showAddExpenseForPerson, setShowAddExpenseForPerson] = useState(null);
  const [newPersonExpenseLabel, setNewPersonExpenseLabel] = useState("");
  const [newPersonExpenseAmount, setNewPersonExpenseAmount] = useState("");
  const addCustomPersonExpense = () => {
    if (!newPersonExpenseLabel.trim() || showAddExpenseForPerson === null) return;
    setExtraPeople((prev) => prev.map((p) => (p.id === showAddExpenseForPerson ? { ...p, expenses: [...p.expenses, { id: Date.now() + Math.random(), label: newPersonExpenseLabel.trim(), amount: Number(newPersonExpenseAmount || 0) }] } : p)));
    setShowAddExpenseForPerson(null);
    setNewPersonExpenseLabel("");
    setNewPersonExpenseAmount("");
  };

  const [showAddCompany, setShowAddCompany] = useState(false);
  const [newCompanyName, setNewCompanyName] = useState("");
  const [showAddSite, setShowAddSite] = useState(false);
  const [newSiteName, setNewSiteName] = useState("");
  const [showAddName, setShowAddName] = useState(false);
  const [newPersonName, setNewPersonName] = useState("");
  const [showAddNinku, setShowAddNinku] = useState(false);
  const [newNinkuValue, setNewNinkuValue] = useState("");
  const [showAddOvertimeRate, setShowAddOvertimeRate] = useState(false);
  const [newOvertimeRateValue, setNewOvertimeRateValue] = useState("");
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [saveExpenseLabelPreset, setSaveExpenseLabelPreset] = useState(false);
  const [newExpenseLabel, setNewExpenseLabel] = useState("");
  const [newExpenseAmount, setNewExpenseAmount] = useState("");
  const [comboSaved, setComboSaved] = useState(false);

  // ---- プリセットの編集(削除)モード ----
  const [editingCompanies, setEditingCompanies] = useState(false);
  const [editingSites, setEditingSites] = useState(false);
  const [editingNames, setEditingNames] = useState(false);
  const [editingTimes, setEditingTimes] = useState(false);
  const [editingNinku, setEditingNinku] = useState(false);
  const [editingOvertimeRate, setEditingOvertimeRate] = useState(false);
  const [editingRoutes, setEditingRoutes] = useState(false);
  const [editingHighwayPresets, setEditingHighwayPresets] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null); // { type, value, label }
  const [confirmItemDelete, setConfirmItemDelete] = useState(null); // { label, onConfirm }
  const requestItemDelete = (label, onConfirm) => setConfirmItemDelete({ label, onConfirm });

  const removeCompanyPreset = (c) => setCompanies((prev) => prev.filter((x) => x !== c));
  const removeSitePreset = (s) => setSitePresets((prev) => prev.filter((x) => x !== s));
  const removeContactPreset = (c) => setContactPresets((prev) => prev.filter((x) => !(x.name === c.name && x.phone === c.phone)));
  const removeNamePreset = (n) => setNamePresets((prev) => prev.filter((x) => x !== n));
  const removeNinkuPreset = (v) => setNinkuPresets((prev) => prev.filter((x) => x !== v));
  const removeOvertimeRatePreset = (v) => setOvertimeRatePresets((prev) => prev.filter((x) => x !== v));
  const removeRoutePreset = (id) => setRoutes((prev) => prev.filter((r) => r.id !== id));
  const removeHighwayPreset = (id) => setHighwayPresets((prev) => prev.filter((h) => h.id !== id));

  const requestDelete = (type, value, label) => setConfirmDelete({ type, value, label });
  const confirmDeleteNow = () => {
    if (!confirmDelete) return;
    const { type, value } = confirmDelete;
    if (type === "company") removeCompanyPreset(value);
    if (type === "site") removeSitePreset(value);
    if (type === "contact") removeContactPreset(value);
    if (type === "name") removeNamePreset(value);
    if (type === "time") setTimePresets((prev) => prev.filter((x) => x !== value));
    if (type === "ninku") removeNinkuPreset(value);
    if (type === "overtimeRate") removeOvertimeRatePreset(value);
    if (type === "route") removeRoutePreset(value);
    if (type === "highwayPreset") removeHighwayPreset(value);
    setConfirmDelete(null);
  };

  const overtimeMin = Number(overtimeMinStr || 0);
  const overtimeRatePerHour = Number(overtimeRateStr || 0);
  const overtimeAmount = overtimeMode === "time" ? Math.round((overtimeMin / 60) * overtimeRatePerHour) : Number(overtimeManual || 0);
  const expensesSum = expensesTotal(expenses);
  const transportsSum = transportsTotal(transports);
  const highwaysSum = highwaysTotal(highways);
  const curRate = taxEnabled ? Number(taxRateStr || 0) : 0;
  const mainTax = totalTax({ ninku: Number(ninku || 0), overtimeAmount, expenses, transports, highways, taxEnabled, taxRate: Number(taxRateStr || 0) });
  const ninkuTaxYen = partTax(ninku, "ninku", curRate);
  const overtimeTaxYen = partTax(overtimeAmount, "overtime", curRate);
  const expensesTaxYen = partTax(expensesSum, "expense", curRate);
  const total = Number(ninku || 0) + overtimeAmount + expensesSum + transportsSum + highwaysSum + mainTax;
  const taxTargetsLabel = Object.keys(TAX_CAT_LABELS).filter((k) => TAX_CATS[k]).map((k) => TAX_CAT_LABELS[k]).join("・") || "なし";
  const [y, m, d] = dateKey.split("-").map(Number);

  // 現在の入力内容を正規化(比較用)。会社・現場名・人工・残業代・燃料費・高速代・諸経費の中身がすべて一致した時だけ「重複」とみなす
  const normalizeForCompare = (o) => JSON.stringify({
    company: o.company || "",
    site: o.site || "",
    ninku: Number(o.ninku || 0),
    overtimeMode: o.overtimeMode,
    overtimeMin: Number(o.overtimeMin || 0),
    overtimeRatePerHour: Number(o.overtimeRatePerHour || 0),
    overtimeAmount: Number(o.overtimeAmount || 0),
    expenses: (o.expenses || []).map((e) => ({ label: e.label, amount: Number(e.amount || 0) })),
    transports: (o.transports || []).map((t) => ({ memo: t.memo, km: Number(t.km || 0), ratePerKm: Number(t.ratePerKm || 0), roundTripKm: !!t.roundTripKm })),
    highways: (o.highways || []).map((h) => ({ fromIC: h.fromIC, toIC: h.toIC, amount: Number(h.amount || 0), roundTrip: !!h.roundTrip })),
  });
  const currentComboSignature = normalizeForCompare({ company, site, ninku, overtimeMode, overtimeMin, overtimeRatePerHour, overtimeAmount, expenses, transports, highways });
  const isDuplicateCombo = comboPresets.some((p) => normalizeForCompare(p) === currentComboSignature);

  const buildStoredPerson = (p) => ({
    name: p.name || "", ninku: Number(p.ninku || 0),
    overtimeMode: p.overtimeMode, overtimeMin: Number(p.overtimeMinStr || 0), overtimeRatePerHour: Number(p.overtimeRateStr || 0),
    overtimeAmount: personOvertimeAmount(p),
    transports: p.transports, highways: p.highways, expenses: p.expenses,
    taxEnabled: p.taxEnabled, taxRate: Number(p.taxRateStr || 0),
  });
  const buildJob = () => ({
    startTime, endTime, mark,
    company, site, siteAddress, contactName, contactPhone, personName, ninku: Number(ninku), overtimeMode, overtimeMin, overtimeRatePerHour, overtimeAmount,
    expenses, transports, highways, extraPeople: extraPeople.map(buildStoredPerson), memo,
    taxEnabled, taxRate: Number(taxRateStr || 0),
  });
  // 終了時刻を入れた時、定時を過ぎた分を残業(時間)に自動で入れる(設定でONの時だけ)
  const changeEndTime = (v) => {
    setEndTime(v);
    if (!autoOvertime || !autoOvertime.enabled) return;
    const e = toMin(v);
    const base = toMin(autoOvertime.endOfDay);
    if (e === null || base === null) return;
    const diff = Math.max(0, e - base);
    setOvertimeMode("time");
    setOvertimeMinStr(diff > 0 ? String(diff) : "");
    setAutoOtNote(diff > 0 ? `定時${autoOvertime.endOfDay}を過ぎた${diff % 60 === 0 ? diff / 60 + "時間" : (diff / 60).toFixed(1) + "時間"}を残業に入れました` : "定時までなので残業は0にしました");
  };
  const save = () => {
    if (site.trim() && siteAddress.trim()) setSiteAddresses((prev) => ({ ...(prev || {}), [site.trim()]: siteAddress.trim() }));
    onSave([buildJob()]);
  };

  const addExpenseQuick = (label) => {
    setExpenses((prev) => [...prev, { id: Date.now(), label, amount: 0 }]);
  };
  const updateExpenseAmount = (id, amountStr) => {
    const amount = Number(amountStr.replace(/[^0-9]/g, "") || 0);
    setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, amount } : e)));
  };
  const updateExpenseLabel = (id, label) => {
    setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, label } : e)));
  };
  const removeExpense = (id) => {
    setExpenses((prev) => prev.filter((e) => e.id !== id));
  };
  const addCustomExpense = () => {
    if (!newExpenseLabel.trim()) return;
    const label = newExpenseLabel.trim();
    if (saveExpenseLabelPreset && !expenseLabelPresets.includes(label)) setExpenseLabelPresets([...expenseLabelPresets, label]);
    setExpenses((prev) => [...prev, { id: Date.now(), label, amount: Number(newExpenseAmount || 0) }]);
    setShowAddExpense(false);
    setNewExpenseLabel("");
    setNewExpenseAmount("");
    setSaveExpenseLabelPreset(false); // 毎回、自分で押した時だけ登録する
  };

  // ---- 燃料費(距離×単価。何回でも追加できる) ----
  const addTransport = (memo, km) => {
    setTransports((prev) => [...prev, { ...emptyTransport(), id: Date.now() + Math.random(), memo: memo || "", km: km !== undefined ? String(km) : "" }]);
  };
  const updateTransport = (id, patch) => {
    setTransports((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  };
  const removeTransport = (id) => {
    setTransports((prev) => prev.filter((t) => t.id !== id));
  };

  // ---- 高速代(金額。何回でも追加できる) ----
  const addHighway = (fromIC, toIC, amount) => {
    setHighways((prev) => [...prev, { ...emptyHighway(), id: Date.now() + Math.random(), fromIC: fromIC || "", toIC: toIC || "", amount: amount !== undefined ? String(amount) : "" }]);
  };
  const updateHighway = (id, patch) => {
    setHighways((prev) => prev.map((h) => (h.id === id ? { ...h, ...patch } : h)));
  };
  const removeHighway = (id) => {
    setHighways((prev) => prev.filter((h) => h.id !== id));
  };

  // ---- ルート(燃料費)プリセット：呼び名+距離(km)を登録。タップで燃料費を1件追加 ----
  const [showAddRoute, setShowAddRoute] = useState(false);
  const [newRouteMemo, setNewRouteMemo] = useState("");
  const [newRouteKm, setNewRouteKm] = useState("");

  const registerRoute = () => {
    if (!newRouteMemo.trim()) return;
    const r = { id: Date.now(), label: newRouteMemo.trim(), km: newRouteKm ? Number(newRouteKm) : "" };
    setRoutes((prev) => [...prev, r]);
    setShowAddRoute(false);
    setNewRouteMemo("");
    setNewRouteKm("");
  };

  // ---- 高速代プリセット：〇〇IC〜〇〇IC+金額を登録。タップで高速代を1件追加 ----
  const [showAddHighwayPreset, setShowAddHighwayPreset] = useState(false);
  const [newHighwayFromIC, setNewHighwayFromIC] = useState("");
  const [newHighwayToIC, setNewHighwayToIC] = useState("");
  const [newHighwayAmount, setNewHighwayAmount] = useState("");

  const registerHighwayPreset = () => {
    if (!newHighwayFromIC.trim() || !newHighwayToIC.trim()) return;
    const h = { id: Date.now(), fromIC: newHighwayFromIC.trim(), toIC: newHighwayToIC.trim(), amount: newHighwayAmount ? Number(newHighwayAmount) : 0 };
    setHighwayPresets((prev) => [...prev, h]);
    setShowAddHighwayPreset(false);
    setNewHighwayFromIC("");
    setNewHighwayToIC("");
    setNewHighwayAmount("");
  };


  const addCompany = () => { if (!newCompanyName.trim()) return; setCompany(newCompanyName.trim()); setShowAddCompany(false); setNewCompanyName(""); };
  const registerCompanyPreset = () => { if (company && !companies.includes(company)) setCompanies([...companies, company]); };
  const addSite = () => { if (!newSiteName.trim()) return; setSite(newSiteName.trim()); setShowAddSite(false); setNewSiteName(""); };
  const registerSitePreset = () => {
    if (site && !sitePresets.includes(site)) setSitePresets([...sitePresets, site]);
    if (site.trim() && siteAddress.trim()) setSiteAddresses((prev) => ({ ...(prev || {}), [site.trim()]: siteAddress.trim() }));
  };
  const addNamePresetDirect = () => { if (!newPersonName.trim()) return; setNamePresets((prev) => prev.includes(newPersonName.trim()) ? prev : [...prev, newPersonName.trim()]); setPersonName(newPersonName.trim()); setShowAddName(false); setNewPersonName(""); };
  const addNinku = () => { const v = Number(newNinkuValue); if (!v) return; setNinku(v); setShowAddNinku(false); setNewNinkuValue(""); };
  const registerNinkuPreset = () => { if (ninku && !ninkuPresets.includes(Number(ninku))) setNinkuPresets([...ninkuPresets, Number(ninku)]); };
  const addOvertimeRatePreset = () => {
    const v = Number(newOvertimeRateValue);
    if (!v) return;
    setOvertimeRateStr(String(v));
    if (!overtimeRatePresets.includes(v)) setOvertimeRatePresets([...overtimeRatePresets, v]);
    setShowAddOvertimeRate(false);
    setNewOvertimeRateValue("");
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div>
            <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>{m}月{d}日 の仕事を入力</div>
            <div style={{ color: "var(--text4)", fontSize: 11 }}>{y}年</div>
          </div>
        </div>

        <Section collapsible label="取引先（請求する相手の会社）" tour="job-company">
          <div style={{ color: "var(--text3)", fontSize: 11, lineHeight: 1.6, marginBottom: 4 }}>
            仕事をくれた会社＝請求書の宛先です。自分の会社名・屋号はここに入れません（自分の名前は「請求書の設定」に入れます）。
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
            <EditToggleButton editing={editingCompanies} onClick={() => setEditingCompanies((v) => !v)} />
          </div>
          <RecentPresetChips
            items={companies}
            renderItem={(c) => (
              <ChipWithDelete key={c} editing={editingCompanies} onDelete={() => requestDelete("company", c, c)}>
                <Chip active={company === c} onClick={() => (editingCompanies ? null : setCompany(c))}><ColorDot name={c} style={{ marginRight: 5, verticalAlign: "middle" }} />{c}</Chip>
              </ChipWithDelete>
            )}
            trailing={!editingCompanies && <Chip onClick={() => setShowAddCompany(true)} isAdd><Plus size={14} /></Chip>}
          />
          {company && !companies.includes(company) && <PresetPrompt label={`「${company}」をプリセットに追加する？`} onYes={registerCompanyPreset} />}
          <ManualInput placeholder="例: 〇〇建設（請求する相手の会社名）" value={company} onChange={setCompany} />
        </Section>

        <Section collapsible label="現場名（任意）">
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
            {sitePresets.length > 0 && <EditToggleButton editing={editingSites} onClick={() => setEditingSites((v) => !v)} />}
          </div>
          <RecentPresetChips
            items={sitePresets}
            renderItem={(s) => (
              <ChipWithDelete key={s} editing={editingSites} onDelete={() => requestDelete("site", s, s)}>
                <Chip active={site === s} onClick={() => (editingSites ? null : pickSite(s))}>{s}</Chip>
              </ChipWithDelete>
            )}
            trailing={!editingSites && <Chip onClick={() => setShowAddSite(true)} isAdd><Plus size={14} /></Chip>}
          />
          {site && !sitePresets.includes(site) && <PresetPrompt label={`「${site}」をプリセットに追加する？`} onYes={registerSitePreset} />}
          <ManualInput placeholder="例: 〇〇マンション新築工事" value={site} onChange={setSite} />
          <div style={{ marginTop: 8 }}>
            <ManualInput placeholder="現場の住所（任意）" value={siteAddress} onChange={setSiteAddress} />
          </div>
        </Section>

        <Section collapsible label="時間（請求書には載りません）">
          {timePresets.length > 0 && (
            <>
              <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
                <EditToggleButton editing={editingTimes} onClick={() => setEditingTimes((v) => !v)} />
              </div>
              <TimePresetChips
                presets={timePresets}
                current={timeKeyOf(startTime, endTime)}
                editing={editingTimes}
                onDelete={(t) => requestDelete("time", t, t)}
                onPick={(t) => { const [st, en] = t.split("〜"); setStartTime(st); changeEndTime(en || ""); }}
              />
              <div style={{ height: 10 }} />
            </>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} style={{ ...inputStyle, flex: 1, minWidth: 0, boxSizing: "border-box", fontSize: 16 }} />
            <span style={{ color: "var(--text3)", fontSize: 14 }}>〜</span>
            <input type="time" value={endTime} onChange={(e) => changeEndTime(e.target.value)} style={{ ...inputStyle, flex: 1, minWidth: 0, boxSizing: "border-box", fontSize: 16 }} />
          </div>
          {(startTime || endTime) && (
            <button onClick={() => { setStartTime(""); setEndTime(""); setAutoOtNote(""); }} style={{ marginTop: 8, background: "none", border: "none", color: "var(--text3)", fontSize: 12, textDecoration: "underline", cursor: "pointer", padding: 0 }}>時間を消す</button>
          )}
          <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 6, lineHeight: 1.6 }}>
            終了は空でもOK。カレンダーの表示や、ロック画面の予定に使います。
            {autoOvertime && autoOvertime.enabled ? `（定時${autoOvertime.endOfDay}より後の終了時刻を入れると、残業に自動で入ります）` : ""}
          </div>
          {autoOtNote && <div style={{ color: "var(--green)", fontSize: 12, marginTop: 6 }}>{autoOtNote}</div>}
          {startTime && !timePresets.includes(timeKeyOf(startTime, endTime)) && (
            <PresetPrompt label={`「${timeKeyOf(startTime, endTime)}」をプリセットに追加する？`} onYes={() => setTimePresets((prev) => sortTimePresets([...prev, timeKeyOf(startTime, endTime)]))} />
          )}
        </Section>

        <Section collapsible label="休日・予定などの文字（カレンダーに表示・任意）">
          <div style={{ color: "var(--text3)", fontSize: 11, lineHeight: 1.6, marginBottom: 8 }}>
            「休日」や「予定」など、この日は休む・予定があると決まっている日に付けると、カレンダーの日付に小さく出ます。3文字まで（絵文字もOK）。「休日」を選ぶと人工は自動で0円になります（あとから金額を入れ直すこともできます）。
          </div>
          <StampPicker value={mark} onChange={(v) => { setMark(v); if (v === "休日") setNinku(0); }} />
        </Section>

        <Section collapsible label="取引先の担当者（任意）">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 8 }}>
            関係先ノートに登録した人から選べます（会社枠の担当者は、この仕事の会社名が一致した時だけ出ます）
          </div>
          {contactOptions.length > 0 && (
            <RecentPresetChips
              items={contactOptions}
              renderItem={(c) => (
                <Chip
                  key={c.key}
                  active={contactName === c.name && contactPhone === c.phone}
                  onClick={() => { setContactName(c.name); setContactPhone(c.phone); }}
                >
                  {c.name}{c.phone ? `　${c.phone}` : ""}
                </Chip>
              )}
            />
          )}
          <ManualInput placeholder="担当者の名前" value={contactName} onChange={setContactName} />
          <div style={{ marginTop: 8 }}>
            <ManualInput placeholder="担当者の電話番号（例: 090-1234-5678）" value={contactPhone} onChange={setContactPhone} />
          </div>
          {askAddRelations && (contactName.trim() || contactPhone.trim()) && !contactOptions.some((c) => c.name === contactName.trim() && c.phone === contactPhone.trim()) && (
            <div style={{ marginTop: 8 }}>
              <PresetPrompt
                label={`「${contactName.trim() || "（名前なし）"}」を${relatedCompany ? `「${relatedCompany.name}」の担当者` : "関係先ノート（個人枠）"}に追加する？`}
                onYes={registerContactToRelations}
              />
            </div>
          )}
        </Section>


        <Section collapsible label="現場に行った人（任意）">
          <div style={{ color: "var(--text3)", fontSize: 11, lineHeight: 1.6, marginBottom: 4 }}>
            自分ひとりで行ったなら自分の名前、人を出した時はその人の名前。請求書の明細に載ります。空のままでもOK。
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
            {namePresets.length > 0 && <EditToggleButton editing={editingNames} onClick={() => setEditingNames((v) => !v)} />}
          </div>
          <RecentPresetChips
            items={namePresets}
            renderItem={(n) => (
              <ChipWithDelete key={n} editing={editingNames} onDelete={() => requestDelete("name", n, n)}>
                <Chip active={personName === n} onClick={() => (editingNames ? null : setPersonName(n))}>{n}</Chip>
              </ChipWithDelete>
            )}
            trailing={!editingNames && <Chip onClick={() => setShowAddName(true)} isAdd><Plus size={14} /></Chip>}
          />
          {personName && !namePresets.includes(personName) && (
            <PresetPrompt label={`「${personName}」をプリセットに追加する？`} onYes={() => setNamePresets((prev) => [...prev, personName])} />
          )}
          <ManualInput placeholder="例: 行った人の名前（自分なら自分の名前）" value={personName} onChange={setPersonName} />
        </Section>

        <Section collapsible label="人工（1日あたり）" tour="job-ninku">
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
            <EditToggleButton editing={editingNinku} onClick={() => setEditingNinku((v) => !v)} />
          </div>
          <RecentPresetChips
            items={ninkuPresets}
            renderItem={(v) => (
              <ChipWithDelete key={v} editing={editingNinku} onDelete={() => requestDelete("ninku", v, yen(v))}>
                <Chip active={Number(ninku) === v} onClick={() => (editingNinku ? null : setNinku(v))}>{yen(v)}</Chip>
              </ChipWithDelete>
            )}
            trailing={!editingNinku && <Chip onClick={() => setShowAddNinku(true)} isAdd><Plus size={14} /></Chip>}
          />
          {ninku && !ninkuPresets.includes(Number(ninku)) && <PresetPrompt label={`「${yen(ninku)}」をプリセットに追加する？`} onYes={registerNinkuPreset} />}
          <ManualInput placeholder="金額を直接入力" value={ninku === 0 ? "" : String(ninku)} onChange={(v) => setNinku(v.replace(/[^0-9]/g, ""))} numeric />
          {ninkuTaxYen !== null && <div style={{ color: "var(--text3)", fontSize: 12, marginTop: 8 }}>→ 消費税 {yen(ninkuTaxYen)}</div>}
        </Section>

        <Section collapsible label="残業代">
          <ChipRow>
            <Chip active={overtimeMode === "time"} onClick={() => setOvertimeMode("time")}>時間で計算</Chip>
            <Chip active={overtimeMode === "manual"} onClick={() => setOvertimeMode("manual")}>金額を直接入力</Chip>
          </ChipRow>
          {overtimeMode === "time" && (
            <div style={{ marginTop: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <span style={{ color: "var(--text3)", fontSize: 11 }}>時給プリセット</span>
                {overtimeRatePresets.length > 0 && <EditToggleButton editing={editingOvertimeRate} onClick={() => setEditingOvertimeRate((v) => !v)} />}
              </div>
              <RecentPresetChips
                items={overtimeRatePresets}
                renderItem={(v) => (
                  <ChipWithDelete key={v} editing={editingOvertimeRate} onDelete={() => requestDelete("overtimeRate", v, `${v}円`)}>
                    <Chip active={Number(overtimeRateStr) === v} onClick={() => (editingOvertimeRate ? null : setOvertimeRateStr(String(v)))}>{v}円</Chip>
                  </ChipWithDelete>
                )}
                trailing={!editingOvertimeRate && <Chip onClick={() => setShowAddOvertimeRate(true)} isAdd><Plus size={14} /></Chip>}
              />
            </div>
          )}
          {overtimeMode === "time" && <OvertimeQuickChips minStr={overtimeMinStr} onPick={setOvertimeMinStr} />}
          {overtimeMode === "time" ? (
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <LabeledField label="残業時間（分）">
                <input type="text" inputMode="numeric" value={overtimeMinStr} placeholder="0" onChange={(e) => setOvertimeMinStr(e.target.value.replace(/[^0-9]/g, ""))} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
              </LabeledField>
              <LabeledField label="時給換算(円/時)">
                <input type="text" inputMode="numeric" value={overtimeRateStr} placeholder="0" onChange={(e) => setOvertimeRateStr(e.target.value.replace(/[^0-9]/g, ""))} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
              </LabeledField>
            </div>
          ) : (
            <ManualInput placeholder="残業代の金額" value={overtimeManual === 0 ? "" : String(overtimeManual)} onChange={(v) => setOvertimeManual(v.replace(/[^0-9]/g, ""))} numeric />
          )}
          <div style={{ color: "var(--text3)", fontSize: 12, marginTop: 6 }}>→ 残業代 {yen(overtimeAmount)}</div>
          {overtimeTaxYen !== null && <div style={{ color: "var(--text3)", fontSize: 12, marginTop: 4 }}>→ 消費税 {yen(overtimeTaxYen)}</div>}
        </Section>

        <Section collapsible label="燃料費">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <div style={{ color: "var(--text3)", fontSize: 11 }}>ルートを選ぶ（距離も一緒に入ります）</div>
            {routes.length > 0 && <EditToggleButton editing={editingRoutes} onClick={() => setEditingRoutes((v) => !v)} />}
          </div>
          <RecentPresetChips
            items={routes.filter((r) => r.label)}
            renderItem={(r) => (
              <ChipWithDelete key={r.id} editing={editingRoutes} onDelete={() => requestDelete("route", r.id, r.label)}>
                <Chip onClick={() => (editingRoutes ? null : addTransport(r.label, r.km))}>
                  {r.label}{r.km ? `（${r.km}km）` : ""}
                </Chip>
              </ChipWithDelete>
            )}
            trailing={!editingRoutes && <Chip onClick={() => setShowAddRoute(true)} isAdd><Plus size={14} /> ルートを登録</Chip>}
          />

          {transports.length > 0 && (
            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              {transports.map((t) => (
                <div key={t.id} style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <input
                      value={t.memo}
                      onChange={(e) => updateTransport(t.id, { memo: e.target.value })}
                      placeholder="行き先メモ（例: 自宅→A社）"
                      style={{ ...inputStyle, flex: 1, boxSizing: "border-box" }}
                    />
                    <button onClick={() => requestItemDelete(`燃料費「${t.memo || "移動"}」`, () => removeTransport(t.id))} style={{ background: "none", border: "none", cursor: "pointer", padding: 2 }}>
                      <Trash2 size={15} color="var(--text4)" />
                    </button>
                  </div>

                  <div style={{ display: "flex", gap: 8 }}>
                    <LabeledField label="距離(km)">
                      <input type="text" inputMode="numeric" value={t.km} placeholder="0" onChange={(e) => updateTransport(t.id, { km: e.target.value.replace(/[^0-9.]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                    </LabeledField>
                    <LabeledField label="1kmあたり(円)">
                      <input type="text" inputMode="numeric" value={t.ratePerKm} placeholder="20" onChange={(e) => updateTransport(t.id, { ratePerKm: e.target.value.replace(/[^0-9.]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                    </LabeledField>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Chip active={t.roundTripKm} onClick={() => updateTransport(t.id, { roundTripKm: !t.roundTripKm })}>往復{t.roundTripKm ? "（×2）✓" : ""}</Chip>
                  </div>
                  <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 6 }}>
                    → {t.km || 0}km × {t.ratePerKm || 0}円{t.roundTripKm ? " × 往復" : ""} = {yen(Number(t.km || 0) * Number(t.ratePerKm || 0) * (t.roundTripKm ? 2 : 1))}
                  </div>

                  <div style={{ color: "var(--accentText)", fontSize: 13, fontWeight: 800, textAlign: "right", marginTop: 10 }}>
                    小計 {yen(transportItemTotal(t))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <button
            onClick={() => addTransport("")}
            style={{ marginTop: 12, width: "100%", background: "var(--card)", border: "1px dashed #F5A623", borderRadius: 10, padding: "10px", color: "var(--accentText)", fontSize: 12, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
          >
            <Plus size={14} /> 燃料費を追加する
          </button>
        </Section>

        <Section collapsible label="高速代">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <div style={{ color: "var(--text3)", fontSize: 11 }}>プリセットを選ぶ（金額も一緒に入ります）</div>
            {highwayPresets.length > 0 && <EditToggleButton editing={editingHighwayPresets} onClick={() => setEditingHighwayPresets((v) => !v)} />}
          </div>
          <RecentPresetChips
            items={highwayPresets}
            renderItem={(h) => (
              <ChipWithDelete key={h.id} editing={editingHighwayPresets} onDelete={() => requestDelete("highwayPreset", h.id, `${h.fromIC}IC〜${h.toIC}IC`)}>
                <Chip onClick={() => (editingHighwayPresets ? null : addHighway(h.fromIC, h.toIC, h.amount))}>
                  {h.fromIC}IC〜{h.toIC}IC{h.amount ? `（${yen(h.amount)}）` : ""}
                </Chip>
              </ChipWithDelete>
            )}
            trailing={!editingHighwayPresets && <Chip onClick={() => setShowAddHighwayPreset(true)} isAdd><Plus size={14} /> プリセットを登録</Chip>}
          />

          {highways.length > 0 && (
            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              {highways.map((h) => (
                <div key={h.id} style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10, flexWrap: "wrap" }}>
                    <input
                      value={h.fromIC || ""}
                      onChange={(e) => updateHighway(h.id, { fromIC: e.target.value })}
                      placeholder="〇〇"
                      style={{ ...inputStyle, width: 80, boxSizing: "border-box" }}
                    />
                    <span style={{ color: "var(--text3)", fontSize: 12 }}>IC〜</span>
                    <input
                      value={h.toIC || ""}
                      onChange={(e) => updateHighway(h.id, { toIC: e.target.value })}
                      placeholder="〇〇"
                      style={{ ...inputStyle, width: 80, boxSizing: "border-box" }}
                    />
                    <span style={{ color: "var(--text3)", fontSize: 12 }}>IC</span>
                    <button onClick={() => requestItemDelete(`高速代「${h.fromIC || ""}IC〜${h.toIC || ""}IC」`, () => removeHighway(h.id))} style={{ background: "none", border: "none", cursor: "pointer", padding: 2, marginLeft: "auto" }}>
                      <Trash2 size={15} color="var(--text4)" />
                    </button>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                    <LabeledField label="片道の金額">
                      <input type="text" inputMode="numeric" value={h.amount} placeholder="0" onChange={(e) => updateHighway(h.id, { amount: e.target.value.replace(/[^0-9]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                    </LabeledField>
                    <Chip active={h.roundTrip} onClick={() => updateHighway(h.id, { roundTrip: !h.roundTrip })}>往復{h.roundTrip ? "（×2）✓" : ""}</Chip>
                  </div>
                  <div style={{ color: "var(--accentText)", fontSize: 13, fontWeight: 800, textAlign: "right", marginTop: 10 }}>
                    小計 {yen(highwayItemTotal(h))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <button
            onClick={() => addHighway("")}
            style={{ marginTop: 12, width: "100%", background: "var(--card)", border: "1px dashed #F5A623", borderRadius: 10, padding: "10px", color: "var(--accentText)", fontSize: 12, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
          >
            <Plus size={14} /> 高速代を追加する
          </button>
        </Section>

        <Section collapsible label="諸経費">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 8 }}>タップですぐ追加（人工・残業代を含め、下のリストで自由に編集できます）</div>
          <ChipRow>
            {expenseLabelPresets.map((label) => (
              <Chip key={label} onClick={() => addExpenseQuick(label)}>{label}</Chip>
            ))}
            <Chip onClick={() => setShowAddExpense(true)} isAdd><Plus size={14} /> その他</Chip>
          </ChipRow>

          {expenses.length > 0 && (
            <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              {expenses.map((e) => (
                <div key={e.id} style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 10px", flexWrap: "wrap" }}>
                  <input
                    value={e.label}
                    onChange={(ev) => updateExpenseLabel(e.id, ev.target.value)}
                    style={{ ...inputStyle, flex: "1 1 80px", minWidth: 0, background: "transparent", border: "none", padding: "2px 0" }}
                  />
                  <input
                    type="text" inputMode="numeric" placeholder="0"
                    value={e.amount === 0 ? "" : String(e.amount)}
                    onChange={(ev) => updateExpenseAmount(e.id, ev.target.value)}
                    style={{ ...inputStyle, width: 80, flexShrink: 0, boxSizing: "border-box", textAlign: "right" }}
                  />
                  <span style={{ color: "var(--text3)", fontSize: 11 }}>円</span>
                  <button onClick={() => requestItemDelete(`諸経費「${e.label || "項目"}」`, () => removeExpense(e.id))} style={{ background: "none", border: "none", cursor: "pointer", padding: 2 }}>
                    <Trash2 size={14} color="var(--text3)" />
                  </button>
                </div>
              ))}
              <div style={{ color: "var(--green)", fontSize: 12, fontWeight: 700, textAlign: "right" }}>小計 {yen(expensesSum)}</div>
            </div>
          )}
          {expensesTaxYen !== null && <div style={{ color: "var(--text3)", fontSize: 12, marginTop: 8 }}>→ 消費税 {yen(expensesTaxYen)}</div>}
        </Section>

        <Section collapsible label="消費税">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 8, lineHeight: 1.6 }}>ONにすると「{taxTargetsLabel}」に消費税がかかります（対象の項目は設定で変えられます）</div>
          <Chip active={taxEnabled} onClick={() => setTaxEnabled((v) => !v)}>消費税をかける{taxEnabled ? "✓" : ""}</Chip>
          {taxEnabled && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10 }}>
              <input type="text" inputMode="numeric" value={taxRateStr} onChange={(e) => setTaxRateStr(e.target.value.replace(/[^0-9]/g, ""))} style={{ ...inputStyle, width: 70, boxSizing: "border-box" }} />
              <span style={{ color: "var(--text3)", fontSize: 12 }}>% → 消費税 {yen(mainTax)}</span>
            </div>
          )}
        </Section>

        {extraPeople.map((p, idx) => (
          <div key={p.id} style={{ marginTop: 18, background: "var(--card2)", border: "1px solid #F5A623", borderRadius: 14, padding: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <div style={{ color: "var(--accentText)", fontSize: 13, fontWeight: 800 }}>追加の人（{idx + 2}人目）・会社/現場は共通</div>
              <button onClick={() => requestItemDelete(`追加の人「${p.name || "名前未設定"}」`, () => removePerson(p.id))} style={{ background: "none", border: "none", cursor: "pointer", padding: 2 }}>
                <Trash2 size={15} color="var(--text3)" />
              </button>
            </div>

            <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, marginBottom: 6 }}>一緒に行った人の名前（任意）</div>
            {namePresets.length > 0 && (
              <ChipRow>
                {namePresets.map((n) => (
                  <Chip key={n} active={p.name === n} onClick={() => updatePerson(p.id, { name: n })}>{n}</Chip>
                ))}
              </ChipRow>
            )}
            <ManualInput placeholder="例: 佐藤（一緒に行った人の名前）" value={p.name} onChange={(v) => updatePerson(p.id, { name: v })} />
            {p.name && !namePresets.includes(p.name) && (
              <PresetPrompt label={`「${p.name}」をプリセットに追加する？`} onYes={() => setNamePresets((prev) => [...prev, p.name])} />
            )}

            <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, margin: "12px 0 6px" }}>人工</div>
            <RecentPresetChips
              items={ninkuPresets}
              renderItem={(v) => (
                <Chip key={v} active={Number(p.ninku) === v} onClick={() => updatePerson(p.id, { ninku: v })}>{yen(v)}</Chip>
              )}
            />
            <ManualInput placeholder="金額を直接入力" value={p.ninku === 0 ? "" : String(p.ninku)} onChange={(v) => updatePerson(p.id, { ninku: v.replace(/[^0-9]/g, "") })} numeric />

            <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, margin: "12px 0 6px" }}>残業代</div>
            <ChipRow>
              <Chip active={p.overtimeMode === "time"} onClick={() => updatePerson(p.id, { overtimeMode: "time" })}>時間で計算</Chip>
              <Chip active={p.overtimeMode === "manual"} onClick={() => updatePerson(p.id, { overtimeMode: "manual" })}>金額を直接入力</Chip>
            </ChipRow>
            {p.overtimeMode === "time" && overtimeRatePresets.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <ChipRow>
                  {overtimeRatePresets.map((v) => (
                    <Chip key={v} active={Number(p.overtimeRateStr) === v} onClick={() => updatePerson(p.id, { overtimeRateStr: String(v) })}>{v}円</Chip>
                  ))}
                </ChipRow>
              </div>
            )}
            {p.overtimeMode === "time" && <OvertimeQuickChips minStr={p.overtimeMinStr} onPick={(v) => updatePerson(p.id, { overtimeMinStr: v })} />}
            {p.overtimeMode === "time" ? (
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <LabeledField label="残業時間（分）">
                  <input type="text" inputMode="numeric" value={p.overtimeMinStr} placeholder="0" onChange={(e) => updatePerson(p.id, { overtimeMinStr: e.target.value.replace(/[^0-9]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                </LabeledField>
                <LabeledField label="時給換算(円/時)">
                  <input type="text" inputMode="numeric" value={p.overtimeRateStr} placeholder="0" onChange={(e) => updatePerson(p.id, { overtimeRateStr: e.target.value.replace(/[^0-9]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                </LabeledField>
              </div>
            ) : (
              <ManualInput placeholder="残業代の金額" value={p.overtimeManual === 0 ? "" : String(p.overtimeManual)} onChange={(v) => updatePerson(p.id, { overtimeManual: Number(v.replace(/[^0-9]/g, "") || 0) })} numeric />
            )}
            <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 6 }}>→ 残業代 {yen(personOvertimeAmount(p))}</div>

            <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, margin: "14px 0 6px" }}>燃料費</div>
            <ChipRow>
              {routes.filter((r) => r.label).map((r) => (
                <Chip key={r.id} onClick={() => addPersonTransport(p.id, r.label, r.km)}>{r.label}{r.km ? `（${r.km}km）` : ""}</Chip>
              ))}
            </ChipRow>
            {p.transports.length > 0 && (
              <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
                {p.transports.map((t) => (
                  <div key={t.id} style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                      <input value={t.memo} onChange={(e) => updatePersonTransport(p.id, t.id, { memo: e.target.value })} placeholder="行き先メモ" style={{ ...inputStyle, flex: 1, boxSizing: "border-box" }} />
                      <button onClick={() => requestItemDelete(`燃料費「${t.memo || "移動"}」`, () => removePersonTransport(p.id, t.id))} style={{ background: "none", border: "none", cursor: "pointer", padding: 2 }}>
                        <Trash2 size={14} color="var(--text4)" />
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <LabeledField label="距離(km)">
                        <input type="text" inputMode="numeric" value={t.km} placeholder="0" onChange={(e) => updatePersonTransport(p.id, t.id, { km: e.target.value.replace(/[^0-9.]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                      </LabeledField>
                      <LabeledField label="1kmあたり(円)">
                        <input type="text" inputMode="numeric" value={t.ratePerKm} placeholder="20" onChange={(e) => updatePersonTransport(p.id, t.id, { ratePerKm: e.target.value.replace(/[^0-9.]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                      </LabeledField>
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <Chip active={t.roundTripKm} onClick={() => updatePersonTransport(p.id, t.id, { roundTripKm: !t.roundTripKm })}>往復{t.roundTripKm ? "（×2）✓" : ""}</Chip>
                    </div>
                    <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 6 }}>
                      → {t.km || 0}km × {t.ratePerKm || 0}円{t.roundTripKm ? " × 往復" : ""} = {yen(Number(t.km || 0) * Number(t.ratePerKm || 0) * (t.roundTripKm ? 2 : 1))}
                    </div>
                    <div style={{ color: "var(--accentText)", fontSize: 12, fontWeight: 800, textAlign: "right", marginTop: 8 }}>小計 {yen(transportItemTotal(t))}</div>
                  </div>
                ))}
              </div>
            )}
            <button
              onClick={() => addPersonTransport(p.id, "")}
              style={{ marginTop: 8, width: "100%", background: "var(--card)", border: "1px dashed #F5A623", borderRadius: 10, padding: "9px", color: "var(--accentText)", fontSize: 12, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
            >
              <Plus size={13} /> 燃料費を追加する
            </button>

            <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, margin: "14px 0 6px" }}>高速代</div>
            <ChipRow>
              {highwayPresets.map((h) => (
                <Chip key={h.id} onClick={() => addPersonHighway(p.id, h.fromIC, h.toIC, h.amount)}>{h.fromIC}IC〜{h.toIC}IC{h.amount ? `（${yen(h.amount)}）` : ""}</Chip>
              ))}
            </ChipRow>
            {p.highways.length > 0 && (
              <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
                {p.highways.map((h) => (
                  <div key={h.id} style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
                      <input value={h.fromIC || ""} onChange={(e) => updatePersonHighway(p.id, h.id, { fromIC: e.target.value })} placeholder="〇〇" style={{ ...inputStyle, width: 80, boxSizing: "border-box" }} />
                      <span style={{ color: "var(--text3)", fontSize: 12 }}>IC〜</span>
                      <input value={h.toIC || ""} onChange={(e) => updatePersonHighway(p.id, h.id, { toIC: e.target.value })} placeholder="〇〇" style={{ ...inputStyle, width: 80, boxSizing: "border-box" }} />
                      <span style={{ color: "var(--text3)", fontSize: 12 }}>IC</span>
                      <button onClick={() => requestItemDelete(`高速代「${h.fromIC || ""}IC〜${h.toIC || ""}IC」`, () => removePersonHighway(p.id, h.id))} style={{ background: "none", border: "none", cursor: "pointer", padding: 2, marginLeft: "auto" }}>
                        <Trash2 size={14} color="var(--text4)" />
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
                      <LabeledField label="片道の金額">
                        <input type="text" inputMode="numeric" value={h.amount} placeholder="0" onChange={(e) => updatePersonHighway(p.id, h.id, { amount: e.target.value.replace(/[^0-9]/g, "") })} style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
                      </LabeledField>
                      <Chip active={h.roundTrip} onClick={() => updatePersonHighway(p.id, h.id, { roundTrip: !h.roundTrip })}>往復{h.roundTrip ? "（×2）✓" : ""}</Chip>
                    </div>
                    <div style={{ color: "var(--accentText)", fontSize: 12, fontWeight: 800, textAlign: "right", marginTop: 8 }}>小計 {yen(highwayItemTotal(h))}</div>
                  </div>
                ))}
              </div>
            )}
            <button
              onClick={() => addPersonHighway(p.id, "")}
              style={{ marginTop: 8, width: "100%", background: "var(--card)", border: "1px dashed #F5A623", borderRadius: 10, padding: "9px", color: "var(--accentText)", fontSize: 12, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
            >
              <Plus size={13} /> 高速代を追加する
            </button>

            <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, margin: "14px 0 6px" }}>諸経費</div>
            <ChipRow>
              {expenseLabelPresets.map((label) => (
                <Chip key={label} onClick={() => addPersonExpense(p.id, label)}>{label}</Chip>
              ))}
              <Chip onClick={() => setShowAddExpenseForPerson(p.id)} isAdd><Plus size={14} /> その他</Chip>
            </ChipRow>
            {p.expenses.length > 0 && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                {p.expenses.map((e) => (
                  <div key={e.id} style={{ display: "flex", alignItems: "center", gap: 6, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 10px", flexWrap: "wrap" }}>
                    <input value={e.label} onChange={(ev) => updatePersonExpense(p.id, e.id, { label: ev.target.value })} style={{ ...inputStyle, flex: "1 1 70px", minWidth: 0, background: "transparent", border: "none", padding: "2px 0" }} />
                    <input type="text" inputMode="numeric" placeholder="0" value={e.amount === 0 ? "" : String(e.amount)} onChange={(ev) => updatePersonExpense(p.id, e.id, { amount: Number(ev.target.value.replace(/[^0-9]/g, "") || 0) })} style={{ ...inputStyle, width: 80, flexShrink: 0, boxSizing: "border-box", textAlign: "right" }} />
                    <span style={{ color: "var(--text3)", fontSize: 11 }}>円</span>
                    <button onClick={() => requestItemDelete(`諸経費「${e.label || "項目"}」`, () => removePersonExpense(p.id, e.id))} style={{ background: "none", border: "none", cursor: "pointer", padding: 2 }}>
                      <Trash2 size={13} color="var(--text3)" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, margin: "14px 0 6px" }}>消費税</div>
            <Chip active={p.taxEnabled} onClick={() => updatePerson(p.id, { taxEnabled: !p.taxEnabled })}>消費税をかける{p.taxEnabled ? "✓" : ""}</Chip>
            {p.taxEnabled && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8 }}>
                <input type="text" inputMode="numeric" value={p.taxRateStr} onChange={(e) => updatePerson(p.id, { taxRateStr: e.target.value.replace(/[^0-9]/g, "") })} style={{ ...inputStyle, width: 70, boxSizing: "border-box" }} />
                <span style={{ color: "var(--text3)", fontSize: 12 }}>% → 消費税 {yen(personTaxAmount(p))}</span>
              </div>
            )}

            <div style={{ color: "var(--accentText)", fontSize: 13, fontWeight: 800, textAlign: "right", marginTop: 10 }}>
              小計 {yen(personTotal(p))}
            </div>
          </div>
        ))}

        <button
          onClick={addPerson}
          style={{ marginTop: 14, width: "100%", background: "var(--card)", border: "1px dashed #F5A623", borderRadius: 12, padding: "12px", color: "var(--accentText)", fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, cursor: "pointer" }}
        >
          <Plus size={15} />同じ現場でもう1人分を追加する
        </button>

        <Section collapsible label="メモ（任意）">
          <textarea value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="現場の内容など" style={{ ...inputStyle, width: "100%", minHeight: 60, resize: "vertical", boxSizing: "border-box" }} />
        </Section>

        {company && !isDuplicateCombo && !comboSaved && (
          <div style={{ marginTop: 14, display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card2)", border: "1px dashed #F5A623", borderRadius: 10, padding: "10px 12px" }}>
            <span style={{ color: "var(--accentText)", fontSize: 12, fontWeight: 600 }}>この組み合わせをワンタップ用に登録する？</span>
            <button
              onClick={() => { onSaveCombo(buildJob()); setComboSaved(true); }}
              style={{ background: "#F5A623", border: "none", borderRadius: 6, padding: "5px 12px", fontSize: 11, fontWeight: 700, color: "#1C1F26", cursor: "pointer" }}
            >
              登録
            </button>
          </div>
        )}
        {comboSaved && <div style={{ marginTop: 10, color: "var(--green)", fontSize: 11 }}>✓ ワンタップ用に登録しました</div>}

        <div style={{ marginTop: 18, background: "linear-gradient(135deg,#F5A623,#E8871E)", borderRadius: 14, padding: "14px 18px" }}>
          <div style={{ color: "#3A2A08", fontSize: 12, fontWeight: 700 }}>
            {extraPeople.length > 0 ? `この件の合計（${extraPeople.length + 1}人分）` : "この件の合計"}
          </div>
          <div style={{ color: "#1C1F26", fontSize: 24, fontWeight: 800 }}>
            {yen(total + extraPeople.reduce((s, p) => s + personTotal(p), 0))}
          </div>
          {(mainTax + extraPeople.reduce((s, p) => s + personTaxAmount(p), 0)) > 0 && (
            <div style={{ color: "#3A2A08", fontSize: 11, marginTop: 4 }}>うち消費税 {yen(mainTax + extraPeople.reduce((s, p) => s + personTaxAmount(p), 0))}（請求書では会社ごとにまとめて計算）</div>
          )}
        </div>

        <button data-tour="job-save" onClick={save} style={{ marginTop: 16, width: "100%", background: "#F5A623", border: "none", borderRadius: 12, padding: "14px", color: "#1C1F26", fontSize: 15, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, cursor: "pointer" }}>
          <Check size={18} />保存する
        </button>
      </div>

      {showAddCompany && (
        <Modal onClose={() => setShowAddCompany(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>取引先を追加</div>
          <input autoFocus value={newCompanyName} onChange={(e) => setNewCompanyName(e.target.value)} placeholder="例: 〇〇建設（請求する相手の会社名）" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={addCompany} style={modalBtnStyle}>決定</button>
        </Modal>
      )}
      {showAddSite && (
        <Modal onClose={() => setShowAddSite(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>現場名を追加</div>
          <input autoFocus value={newSiteName} onChange={(e) => setNewSiteName(e.target.value)} placeholder="例: 〇〇マンション新築工事" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={addSite} style={modalBtnStyle}>決定</button>
        </Modal>
      )}
      {showAddName && (
        <Modal onClose={() => setShowAddName(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>現場に行った人を追加</div>
          <input autoFocus value={newPersonName} onChange={(e) => setNewPersonName(e.target.value)} placeholder="例: 佐藤（行った人の名前）" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={addNamePresetDirect} style={modalBtnStyle}>決定</button>
        </Modal>
      )}
      {showAddNinku && (
        <Modal onClose={() => setShowAddNinku(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>人工の金額を追加</div>
          <input autoFocus type="number" value={newNinkuValue} onChange={(e) => setNewNinkuValue(e.target.value)} placeholder="例: 22000" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={addNinku} style={modalBtnStyle}>決定</button>
        </Modal>
      )}
      {showAddOvertimeRate && (
        <Modal onClose={() => setShowAddOvertimeRate(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>時給換算を追加</div>
          <input autoFocus type="number" value={newOvertimeRateValue} onChange={(e) => setNewOvertimeRateValue(e.target.value)} placeholder="例: 3000" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={addOvertimeRatePreset} style={modalBtnStyle}>決定</button>
        </Modal>
      )}
      {showAddExpense && (
        <Modal onClose={() => { setShowAddExpense(false); setSaveExpenseLabelPreset(false); }}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>諸経費を追加</div>
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 6 }}>項目名</div>
          <input autoFocus value={newExpenseLabel} onChange={(e) => setNewExpenseLabel(e.target.value)} placeholder="例: 駐車場代" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 12, marginBottom: 6 }}>金額</div>
          <input type="text" inputMode="numeric" value={newExpenseAmount} onChange={(e) => setNewExpenseAmount(e.target.value.replace(/[^0-9]/g, ""))} placeholder="例: 500" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <div style={{ marginTop: 12 }}>
            <Chip active={saveExpenseLabelPreset} onClick={() => setSaveExpenseLabelPreset((v) => !v)}>次回からプリセットに登録する{saveExpenseLabelPreset ? "✓" : ""}</Chip>
          </div>
          <button onClick={addCustomExpense} style={modalBtnStyle}>追加する</button>
        </Modal>
      )}
      {showAddExpenseForPerson !== null && (
        <Modal onClose={() => setShowAddExpenseForPerson(null)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>諸経費を追加</div>
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 6 }}>項目名</div>
          <input autoFocus value={newPersonExpenseLabel} onChange={(e) => setNewPersonExpenseLabel(e.target.value)} placeholder="例: 駐車場代" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 12, marginBottom: 6 }}>金額</div>
          <input type="text" inputMode="numeric" value={newPersonExpenseAmount} onChange={(e) => setNewPersonExpenseAmount(e.target.value.replace(/[^0-9]/g, ""))} placeholder="例: 500" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={addCustomPersonExpense} style={modalBtnStyle}>追加する</button>
        </Modal>
      )}
      {showAddRoute && (
        <Modal onClose={() => setShowAddRoute(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>ルートを登録</div>
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 6 }}>呼び名（例: 自宅→A社）</div>
          <input autoFocus value={newRouteMemo} onChange={(e) => setNewRouteMemo(e.target.value)} placeholder="例: 自宅→A社" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 12, marginBottom: 6 }}>距離(km)</div>
          <input type="text" inputMode="numeric" value={newRouteKm} onChange={(e) => setNewRouteKm(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="例: 18" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={registerRoute} style={modalBtnStyle}>登録する</button>
        </Modal>
      )}
      {showAddHighwayPreset && (
        <Modal onClose={() => setShowAddHighwayPreset(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 10 }}>高速代プリセットを登録</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <input autoFocus value={newHighwayFromIC} onChange={(e) => setNewHighwayFromIC(e.target.value)} placeholder="〇〇" style={{ ...inputStyle, width: 90, boxSizing: "border-box" }} />
            <span style={{ color: "var(--text3)", fontSize: 12 }}>IC〜</span>
            <input value={newHighwayToIC} onChange={(e) => setNewHighwayToIC(e.target.value)} placeholder="〇〇" style={{ ...inputStyle, width: 90, boxSizing: "border-box" }} />
            <span style={{ color: "var(--text3)", fontSize: 12 }}>IC</span>
          </div>
          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 12, marginBottom: 6 }}>金額（片道）</div>
          <input type="text" inputMode="numeric" value={newHighwayAmount} onChange={(e) => setNewHighwayAmount(e.target.value.replace(/[^0-9]/g, ""))} placeholder="例: 1500" style={{ ...inputStyle, width: "100%", boxSizing: "border-box" }} />
          <button onClick={registerHighwayPreset} style={modalBtnStyle}>登録する</button>
        </Modal>
      )}

      {confirmDelete && (
        <Modal onClose={() => setConfirmDelete(null)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>削除しますか？</div>
          <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 16 }}>「{confirmDelete.label}」をプリセットから削除します</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmDelete(null)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
            <button onClick={confirmDeleteNow} style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>削除する</button>
          </div>
        </Modal>
      )}
      {confirmItemDelete && (
        <Modal onClose={() => setConfirmItemDelete(null)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>削除しますか？</div>
          <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 16 }}>{confirmItemDelete.label}を削除します</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmItemDelete(null)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
            <button
              onClick={() => { confirmItemDelete.onConfirm(); setConfirmItemDelete(null); }}
              style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}
            >
              削除する
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---- プリセット編集用の小さい部品 ----
function EditToggleButton({ editing, onClick }) {
  return (
    <button
      onClick={onClick}
      style={{
        background: editing ? "#F5A623" : "var(--card)",
        border: "1px solid #F5A623",
        borderRadius: 8,
        color: editing ? "#1C1F26" : "var(--accentText)",
        fontSize: 11, fontWeight: 800, cursor: "pointer", padding: "5px 10px",
        display: "flex", alignItems: "center", gap: 4,
      }}
    >
      <Pencil size={11} />
      {editing ? "完了" : "編集"}
    </button>
  );
}
function ChipWithDelete({ editing, onDelete, children }) {
  return (
    <div style={{ position: "relative" }}>
      {children}
      {editing && (
        <button
          onClick={onDelete}
          style={{
            position: "absolute", top: -8, right: -8, width: 22, height: 22, borderRadius: 11,
            background: "var(--red)", border: "2px solid var(--bg)", color: "var(--text)", fontSize: 13, fontWeight: 800,
            cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}

// ------------------- まとめて予定追加画面 -------------------
function BulkAddView({ initialYear, initialMonth, entries, comboPresets, sitePresets, timePresets = [], companies, ninkuPresets, alwaysTaxEnabled, alwaysTaxRate, onBack, onApply, onBulkDelete, onBulkTax }) {
  const [mode, setMode] = useState("add"); // "add" | "delete" | "tax"
  const [year, setYear] = useState(initialYear);
  const [month, setMonth] = useState(initialMonth);
  const [selectedPreset, setSelectedPreset] = useState(comboPresets[0] || "custom");
  // ワンタップ登録がなくても、その場で会社と人工を選んで追加できる
  const [bulkStart, setBulkStart] = useState("");
  const [bulkMark, setBulkMark] = useState("");
  const [bulkEnd, setBulkEnd] = useState("");
  const [customCompany, setCustomCompany] = useState(companies[companies.length - 1] || "");
  const [customNinku, setCustomNinku] = useState(ninkuPresets[0] ? String(ninkuPresets[0]) : "");
  const customJob = { ...emptyJob(alwaysTaxEnabled, alwaysTaxRate), company: customCompany.trim(), ninku: Number(customNinku || 0) };
  const offJob = { ...emptyJob(false, 10), company: "", ninku: 0 }; // 休日・予定だけ(金額なし)
  const effectivePreset = selectedPreset === "off" ? offJob : selectedPreset === "custom" ? (customCompany.trim() || bulkMark ? customJob : null) : selectedPreset;
  // 「休日」を選んだら、上で選んだ内容の金額が入らないように「金額なし」に切り替える
  const pickBulkMark = (v) => { setBulkMark(v); if (v === "休日") setSelectedPreset("off"); };
  const [overrideSite, setOverrideSite] = useState(""); // 空なら現場名はプリセットのまま
  const [selectedDates, setSelectedDates] = useState([]); // ["2026-08-07", ...]
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkTaxEnabled, setBulkTaxEnabled] = useState(true);
  const [bulkTaxRateStr, setBulkTaxRateStr] = useState("10");
  const [confirmBulkTax, setConfirmBulkTax] = useState(false);

  const daysInMonth = new Date(year, month, 0).getDate();
  const firstWeekday = new Date(year, month - 1, 1).getDay();

  const changeMonth = (delta) => {
    let m = month + delta, y = year;
    if (m > 12) { m = 1; y++; }
    if (m < 1) { m = 12; y--; }
    setMonth(m); setYear(y);
  };

  const toggleDate = (k) => {
    setSelectedDates((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  };

  const apply = () => {
    if (!effectivePreset || selectedDates.length === 0) return;
    const { id, ...job } = effectivePreset;
    const finalJob = overrideSite ? { ...job, site: overrideSite } : job;
    onApply(selectedDates, { ...finalJob, startTime: bulkStart, endTime: bulkEnd, mark: bulkMark });
  };

  const selectedDatesWithData = selectedDates.filter((k) => (entries[k] || []).length > 0);

  const modeTitle = mode === "add" ? "まとめて予定を追加" : mode === "delete" ? "まとめて予定を削除" : "まとめて消費税を設定";

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 100px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>{modeTitle}</div>
        </div>

        <ChipRow>
          <Chip active={mode === "add"} onClick={() => { setMode("add"); setSelectedDates([]); }}>まとめて追加</Chip>
          <Chip active={mode === "delete"} onClick={() => { setMode("delete"); setSelectedDates([]); }}>まとめて削除</Chip>
          <Chip active={mode === "tax"} onClick={() => { setMode("tax"); setSelectedDates([]); }}>まとめて消費税</Chip>
        </ChipRow>
        <div style={{ marginBottom: 18 }} />

        {mode === "add" && (
          <>
            <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>① 追加する内容を選ぶ</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: selectedPreset === "custom" ? 10 : 22 }}>
              <button
                onClick={() => { setSelectedPreset("off"); if (!bulkMark) setBulkMark("休日"); }}
                style={{
                  padding: "10px 14px", borderRadius: 12,
                  border: selectedPreset === "off" ? "1.5px solid #F5A623" : "1px solid var(--line)",
                  background: selectedPreset === "off" ? "rgba(245,166,35,0.15)" : "var(--card)",
                  color: selectedPreset === "off" ? "var(--accentText)" : "var(--text2)",
                  fontSize: 12, fontWeight: 700, cursor: "pointer", textAlign: "left",
                  display: "flex", flexDirection: "column", gap: 2,
                }}
              >
                <span>休日・予定だけ</span>
                <span style={{ fontWeight: 500, fontSize: 11, opacity: 0.8 }}>金額なし（請求なし）</span>
              </button>
              {comboPresets.map((p) => (
                <button
                  key={p.id}
                  onClick={() => setSelectedPreset(p)}
                  style={{
                    padding: "10px 14px", borderRadius: 12,
                    border: selectedPreset?.id === p.id ? "1.5px solid #F5A623" : "1px solid var(--line)",
                    background: selectedPreset?.id === p.id ? "rgba(245,166,35,0.15)" : "var(--card)",
                    color: selectedPreset?.id === p.id ? "var(--accentText)" : "var(--text2)",
                    fontSize: 12, fontWeight: 700, cursor: "pointer", textAlign: "left",
                    display: "flex", flexDirection: "column", gap: 2,
                  }}
                >
                  <span>{p.company || "会社未設定"}{p.site ? `　${p.site}` : ""}</span>
                  <span style={{ fontWeight: 500, fontSize: 11, opacity: 0.8 }}>{yen(jobTotal(p))}</span>
                </button>
              ))}
              <button
                onClick={() => setSelectedPreset("custom")}
                style={{
                  padding: "10px 14px", borderRadius: 12,
                  border: selectedPreset === "custom" ? "1.5px solid #F5A623" : "1px dashed #F5A623",
                  background: selectedPreset === "custom" ? "rgba(245,166,35,0.15)" : "var(--card)",
                  color: "var(--accentText)", fontSize: 12, fontWeight: 700, cursor: "pointer",
                }}
              >
                ＋ 取引先と人工を選んで追加
              </button>
            </div>
            {selectedPreset === "custom" && (
              <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: 12, marginBottom: 22 }}>
                <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, marginBottom: 6 }}>取引先（請求する相手の会社）</div>
                {companies.length > 0 && (
                  <RecentPresetChips items={companies} renderItem={(c) => <Chip key={c} active={customCompany === c} onClick={() => setCustomCompany(c)}>{c}</Chip>} />
                )}
                <ManualInput placeholder="例: 〇〇建設（自社の予定なら「自社」など）" value={customCompany} onChange={setCustomCompany} />
                <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, margin: "12px 0 6px" }}>人工（1日あたり）</div>
                <RecentPresetChips items={ninkuPresets} renderItem={(v) => <Chip key={v} active={Number(customNinku) === v} onClick={() => setCustomNinku(String(v))}>{yen(v)}</Chip>} />
                <ManualInput placeholder="金額を入力" value={customNinku} onChange={(v) => setCustomNinku(v.replace(/[^0-9]/g, ""))} numeric />
                <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 8, lineHeight: 1.6 }}>人工は0円（空）でもOK。自分の会社の予定など、請求しない予定は0円で入れると請求書には載りません。現場名や残業などは、追加したあと各日の画面で直せます。</div>
              </div>
            )}

            {sitePresets.length > 0 && (
              <>
                <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>
                  ② 現場名を変更する（任意）
                </div>
                <div style={{ color: "var(--text4)", fontSize: 11, marginBottom: 8 }}>
                  選ぶと、選択した内容の現場名をまとめて上書きします。選ばなければプリセットの現場名のままです。
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 22 }}>
                  <Chip active={overrideSite === ""} onClick={() => setOverrideSite("")}>変更しない</Chip>
                  <RecentPresetChips
                    items={sitePresets}
                    renderItem={(s) => (
                      <Chip key={s} active={overrideSite === s} onClick={() => setOverrideSite(s)}>{s}</Chip>
                    )}
                  />
                </div>
              </>
            )}

            <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>時間（任意・請求書には載りません）</div>
            {timePresets.length > 0 && (
              <div style={{ marginBottom: 8 }}>
                <TimePresetChips
                  presets={timePresets}
                  current={timeKeyOf(bulkStart, bulkEnd)}
                  onPick={(t) => { const [st, en] = t.split("〜"); if (timeKeyOf(bulkStart, bulkEnd) === t) { setBulkStart(""); setBulkEnd(""); } else { setBulkStart(st); setBulkEnd(en || ""); } }}
                />
              </div>
            )}
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
              <input type="time" value={bulkStart} onChange={(e) => setBulkStart(e.target.value)} style={{ ...inputStyle, flex: 1, minWidth: 0, boxSizing: "border-box", fontSize: 16 }} />
              <span style={{ color: "var(--text3)", fontSize: 14 }}>〜</span>
              <input type="time" value={bulkEnd} onChange={(e) => setBulkEnd(e.target.value)} style={{ ...inputStyle, flex: 1, minWidth: 0, boxSizing: "border-box", fontSize: 16 }} />
            </div>
            <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>休日・予定などの文字（任意）。休むと決まっている日は「休日」を選んでください</div>
            <div style={{ marginBottom: 22 }}>
              <StampPicker value={bulkMark} onChange={pickBulkMark} />
            </div>
          </>
        )}

        {mode === "tax" && (
          <>
            <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>① 消費税の設定を選ぶ</div>
            <ChipRow>
              <Chip active={bulkTaxEnabled} onClick={() => setBulkTaxEnabled(true)}>消費税をかける</Chip>
              <Chip active={!bulkTaxEnabled} onClick={() => setBulkTaxEnabled(false)}>消費税を適用しない（解除）</Chip>
            </ChipRow>
            {bulkTaxEnabled && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10, marginBottom: 22 }}>
                <input type="text" inputMode="numeric" value={bulkTaxRateStr} onChange={(e) => setBulkTaxRateStr(e.target.value.replace(/[^0-9]/g, ""))} style={{ ...inputStyle, width: 70, boxSizing: "border-box" }} />
                <span style={{ color: "var(--text3)", fontSize: 12 }}>%</span>
              </div>
            )}
            <p style={{ color: "var(--text4)", fontSize: 11, marginBottom: 8 }}>
              選んだ日付のすべての仕事（追加の人も含む）に、この設定を一括で反映します。
            </p>
          </>
        )}

        {(mode === "delete" || mode === "tax" || mode === "add") && (
          <>
            <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>
              {mode === "delete" ? "削除したい日付を選ぶ" : mode === "tax" ? "② 設定したい日付を選ぶ" : `${sitePresets.length > 0 ? "③" : "②"} 日付を選ぶ`}（{selectedDates.length}件選択中）
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card)", borderRadius: 14, padding: "10px 14px", marginBottom: 12, border: "1px solid var(--line)" }}>
              <button onClick={() => changeMonth(-1)} style={iconBtnStyle}><ChevronLeft size={20} color="#F5A623" /></button>
              <div style={{ color: "var(--text)", fontSize: 16, fontWeight: 700 }}>{year}年 {month}月</div>
              <button onClick={() => changeMonth(1)} style={iconBtnStyle}><ChevronRight size={20} color="#F5A623" /></button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(7,minmax(0,1fr))", marginBottom: 6 }}>
              {["日", "月", "火", "水", "木", "金", "土"].map((d, i) => (
                <div key={d} style={{ textAlign: "center", fontSize: 11, color: i === 0 ? "var(--red)" : i === 6 ? "var(--blue)" : "var(--text3)", fontWeight: 700 }}>{d}</div>
              ))}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(7,minmax(0,1fr))", gap: 6 }}>
              {Array.from({ length: firstWeekday }).map((_, i) => <div key={"empty" + i} />)}
              {Array.from({ length: daysInMonth }).map((_, i) => {
                const day = i + 1;
                const k = keyOf(year, month, day);
                const isSelected = selectedDates.includes(k);
                const hasExisting = (entries[k] || []).length > 0;
                return (
                  <button
                    key={day}
                    onClick={() => toggleDate(k)}
                    style={{
                      aspectRatio: "1", borderRadius: 10, width: "100%", minWidth: 0, padding: 0, boxSizing: "border-box",
                      border: isSelected ? "1.5px solid #F5A623" : "1px solid var(--line)",
                      background: isSelected ? "#F5A623" : hasExisting ? "var(--cellData)" : "var(--card)",
                      color: isSelected ? "#1C1F26" : "var(--text2)",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      cursor: "pointer", fontSize: 13, fontWeight: isSelected ? 800 : 600,
                    }}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
            {mode === "add" ? (
              <p style={{ color: "var(--text4)", fontSize: 11, marginTop: 10 }}>
                緑っぽい日はすでに入力がある日です。選択すると追加で登録されます（上書きではありません）。
              </p>
            ) : mode === "delete" ? (
              <p style={{ color: "var(--text4)", fontSize: 11, marginTop: 10 }}>
                緑っぽい日は入力がある日です。選んだ日付の予定はすべて削除されます（一部だけ消すことはできません）。
              </p>
            ) : (
              <p style={{ color: "var(--text4)", fontSize: 11, marginTop: 10 }}>
                緑っぽい日は入力がある日です。選んだ日付のすべての仕事に、上で選んだ消費税設定が一括で反映されます。
              </p>
            )}
          </>
        )}
      </div>

      {mode === "add" && (
        <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: "var(--bg)", borderTop: "1px solid var(--line)", padding: "12px 16px" }}>
          <div style={{ maxWidth: 480, margin: "0 auto" }}>
            <button
              onClick={apply}
              disabled={!effectivePreset || selectedDates.length === 0}
              style={{
                width: "100%", border: "none", borderRadius: 12, padding: "14px",
                background: effectivePreset && selectedDates.length > 0 ? "#F5A623" : "var(--chip)",
                color: effectivePreset && selectedDates.length > 0 ? "#1C1F26" : "var(--text4)",
                fontSize: 15, fontWeight: 800, cursor: effectivePreset && selectedDates.length > 0 ? "pointer" : "not-allowed",
              }}
            >
              {!effectivePreset ? "取引先かスタンプを入れてください" : selectedDates.length > 0 ? `${selectedDates.length}件の日付に追加する` : "日付を選んでください"}
            </button>
          </div>
        </div>
      )}

      {mode === "delete" && (
        <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: "var(--bg)", borderTop: "1px solid var(--line)", padding: "12px 16px" }}>
          <div style={{ maxWidth: 480, margin: "0 auto" }}>
            <button
              onClick={() => setConfirmBulkDelete(true)}
              disabled={selectedDatesWithData.length === 0}
              style={{
                width: "100%", border: "none", borderRadius: 12, padding: "14px",
                background: selectedDatesWithData.length > 0 ? "var(--red)" : "var(--chip)",
                color: selectedDatesWithData.length > 0 ? "var(--text)" : "var(--text4)",
                fontSize: 15, fontWeight: 800, cursor: selectedDatesWithData.length > 0 ? "pointer" : "not-allowed",
              }}
            >
              {selectedDatesWithData.length > 0 ? `${selectedDatesWithData.length}件の日付の予定を削除する` : "予定のある日付を選んでください"}
            </button>
          </div>
        </div>
      )}

      {confirmBulkDelete && (
        <Modal onClose={() => setConfirmBulkDelete(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>削除しますか？</div>
          <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 16 }}>
            選んだ{selectedDatesWithData.length}件の日付の予定を、すべて削除します。この操作は元に戻せません。
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmBulkDelete(false)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
            <button
              onClick={() => { onBulkDelete(selectedDatesWithData); setConfirmBulkDelete(false); }}
              style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}
            >
              削除する
            </button>
          </div>
        </Modal>
      )}

      {mode === "tax" && (
        <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: "var(--bg)", borderTop: "1px solid var(--line)", padding: "12px 16px" }}>
          <div style={{ maxWidth: 480, margin: "0 auto" }}>
            <button
              onClick={() => setConfirmBulkTax(true)}
              disabled={selectedDatesWithData.length === 0}
              style={{
                width: "100%", border: "none", borderRadius: 12, padding: "14px",
                background: selectedDatesWithData.length > 0 ? "#F5A623" : "var(--chip)",
                color: selectedDatesWithData.length > 0 ? "#1C1F26" : "var(--text4)",
                fontSize: 15, fontWeight: 800, cursor: selectedDatesWithData.length > 0 ? "pointer" : "not-allowed",
              }}
            >
              {selectedDatesWithData.length > 0 ? `${selectedDatesWithData.length}件の日付に反映する` : "予定のある日付を選んでください"}
            </button>
          </div>
        </div>
      )}

      {confirmBulkTax && (
        <Modal onClose={() => setConfirmBulkTax(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>反映しますか？</div>
          <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 16 }}>
            選んだ{selectedDatesWithData.length}件の日付のすべての仕事に、
            {bulkTaxEnabled ? `税率${bulkTaxRateStr || 0}%の消費税を適用します。` : "消費税の適用を解除します。"}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmBulkTax(false)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
            <button
              onClick={() => { onBulkTax(selectedDatesWithData, bulkTaxEnabled, Number(bulkTaxRateStr || 0)); setConfirmBulkTax(false); }}
              style={{ flex: 1, background: "#F5A623", border: "none", borderRadius: 10, padding: "11px", color: "#1C1F26", fontWeight: 700, fontSize: 13, cursor: "pointer" }}
            >
              反映する
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ------------------- 会社ごとの履歴画面 -------------------
function HistoryView({ entries, companies, sitePresets, onBack, onOpenDate }) {
  const [groupBy, setGroupBy] = useState("company"); // "company" | "site"

  // entries全体から、会社ごと・現場ごとに「日付・相手先・金額」のリストを作る
  const byCompany = useMemo(() => {
    const map = {};
    Object.entries(entries).forEach(([k, jobs]) => {
      (jobs || []).forEach((j) => {
        const c = j.company || "未設定";
        if (!map[c]) map[c] = [];
        map[c].push({ date: k, sub: j.site || "", total: jobTotal(j) });
      });
    });
    Object.keys(map).forEach((c) => map[c].sort((a, b) => b.date.localeCompare(a.date)));
    return map;
  }, [entries]);

  const bySite = useMemo(() => {
    const map = {};
    Object.entries(entries).forEach(([k, jobs]) => {
      (jobs || []).forEach((j) => {
        if (!j.site) return; // 現場名が無い記録は現場別履歴には出さない
        if (!map[j.site]) map[j.site] = [];
        map[j.site].push({ date: k, sub: j.company || "", total: jobTotal(j) });
      });
    });
    Object.keys(map).forEach((s) => map[s].sort((a, b) => b.date.localeCompare(a.date)));
    return map;
  }, [entries]);

  const groupMap = groupBy === "company" ? byCompany : bySite;
  const nameSource = groupBy === "company" ? companies : sitePresets;

  const allNames = useMemo(() => {
    const set = new Set([...nameSource, ...Object.keys(groupMap)]);
    return Array.from(set).filter((n) => (groupMap[n] || []).length > 0);
  }, [nameSource, groupMap]);

  const [selected, setSelected] = useState(allNames[0] || null);

  // グループ切り替え時に、選択中の項目がリストに無ければ先頭を選び直す
  if (selected && !allNames.includes(selected) && allNames.length > 0) {
    setSelected(allNames[0]);
  }

  const formatDate = (k) => {
    const [y, m, d] = k.split("-").map(Number);
    return `${y}年${m}月${d}日`;
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>履歴</div>
        </div>

        <ChipRow>
          <Chip active={groupBy === "company"} onClick={() => { setGroupBy("company"); setSelected(null); }}>会社ごと</Chip>
          <Chip active={groupBy === "site"} onClick={() => { setGroupBy("site"); setSelected(null); }}>現場ごと</Chip>
        </ChipRow>

        {allNames.length === 0 ? (
          <div style={{ textAlign: "center", padding: "30px 0", color: "var(--text3)", fontSize: 13 }}>
            {groupBy === "company" ? "まだ入力がありません" : "現場名が入力された記録がまだありません"}
          </div>
        ) : (
          <>
            <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, margin: "18px 0 8px" }}>
              {groupBy === "company" ? "会社を選ぶ" : "現場を選ぶ"}
            </div>
            <ChipRow>
              {allNames.map((n) => (
                <Chip key={n} active={selected === n} onClick={() => setSelected(n)}>
                  {n}（{(groupMap[n] || []).length}件）
                </Chip>
              ))}
            </ChipRow>

            {selected && (
              <div style={{ marginTop: 20 }}>
                <div style={{ color: "var(--text3)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>
                  {selected} の記録（{(groupMap[selected] || []).length}件）
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {(groupMap[selected] || []).map((r, i) => (
                    <button
                      key={i}
                      onClick={() => onOpenDate(r.date)}
                      style={{ width: "100%", textAlign: "left", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "10px 12px", display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }}
                    >
                      <div>
                        <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 700 }}>{formatDate(r.date)}</div>
                        {r.sub && <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 2 }}>{r.sub}</div>}
                      </div>
                      <div style={{ color: "var(--accentText)", fontSize: 14, fontWeight: 800 }}>{yen(r.total)}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ------------------- 請求内容確認画面 -------------------
function InvoiceView({ year, month, entries, onBack, profile, setProfile, paymentStatus, setPaymentStatus, pdfLayout, onOpenDate }) {
  const period = invoicePeriod(year, month, profile.closingDay);
  const personRows = useMemo(() => buildPersonRows(entries, period), [entries, period.start, period.end]);
  const byCompany = useMemo(() => companyTotals(personRows), [personRows]);
  const companyList = byCompany.map(([c]) => c);
  const grandTotal = byCompany.reduce((s, [, sm]) => s + sm.total, 0);
  const grandTaxTotal = byCompany.reduce((s, [, sm]) => s + sm.taxTotal, 0);

  // 明細の一覧(1件=1つの仕事。追加の人もまとめて1件)
  const jobRows = useMemo(() => {
    const out = [];
    Object.entries(entries)
      .filter(([k]) => inPeriod(k, period))
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([k, jobs]) => (jobs || []).forEach((j) => { if (jobTotal(j) > 0) out.push({ date: k, job: j }); }));
    return out;
  }, [entries, period.start, period.end]);

  // 入金済みかどうかの管理(月+会社ごと)
  const paymentKey = (companyName) => `${year}-${month}-${companyName}`;
  const isPaid = (companyName) => !!paymentStatus[paymentKey(companyName)];
  const togglePaid = (companyName) => {
    const key = paymentKey(companyName);
    setPaymentStatus((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const [showProfileEdit, setShowProfileEdit] = useState(false);
  // 請求書は会社ごとに作るのが基本(インボイスでは宛先が1つ必要)。最初は1社目を選んでおく
  const [pdfCompanyFilter, setPdfCompanyFilter] = useState(null);
  const selectedCompany = pdfCompanyFilter || companyList[0] || "__all__";

  if (showPdfPreview) {
    const filteredPersonRows = selectedCompany === "__all__" ? personRows : personRows.filter((r) => r.company === selectedCompany);
    return (
      <PdfPreview
        year={year} month={month} period={period} rows={filteredPersonRows}
        companyLabel={selectedCompany !== "__all__" ? selectedCompany : (companyList.length === 1 ? companyList[0] : "")}
        profile={profile}
        pdfLayout={pdfLayout}
        onBack={() => setShowPdfPreview(false)}
      />
    );
  }

  if (showProfileEdit) {
    return <ProfileEditView profile={profile} setProfile={setProfile} onBack={() => setShowProfileEdit(false)} />;
  }

  const smallLine = { color: "var(--text4)", fontSize: 11 };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <FileText size={18} color="#F5A623" />
              <div style={{ color: "var(--text)", fontSize: 17, fontWeight: 800 }}>{year}年{month}月分の請求</div>
            </div>
            <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 2 }}>期間：{period.label}（締め日：{profile.closingDay || "末日"}）</div>
          </div>
        </div>

        {personRows.length === 0 ? (
          <div style={{ textAlign: "center", padding: "40px 0", color: "var(--text4)" }}>この期間の入力はまだありません</div>
        ) : (
          <>
            <div style={{ background: "linear-gradient(135deg,#F5A623,#E8871E)", borderRadius: 14, padding: "16px 18px", marginBottom: 12 }}>
              <div style={{ color: "#3A2A08", fontSize: 12, fontWeight: 700 }}>請求合計</div>
              <div style={{ color: "#1C1F26", fontSize: 28, fontWeight: 800 }}>{yen(grandTotal)}</div>
              {grandTaxTotal > 0 && <div style={{ color: "#3A2A08", fontSize: 12, marginTop: 4 }}>うち消費税 {yen(grandTaxTotal)}</div>}
            </div>

            {/* 請求書を作る(一番よく使うので上に置く) */}
            <div style={{ background: "var(--card)", border: "1px solid #F5A623", borderRadius: 14, padding: 14, marginBottom: 12 }}>
              {companyList.length > 1 && (
                <>
                  <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>どの会社の請求書を作る？</div>
                  <ChipRow>
                    {companyList.map((c) => (
                      <Chip key={c} active={selectedCompany === c} onClick={() => setPdfCompanyFilter(c)}>{c}</Chip>
                    ))}
                    <Chip active={selectedCompany === "__all__"} onClick={() => setPdfCompanyFilter("__all__")}>全部まとめて</Chip>
                  </ChipRow>
                  {selectedCompany === "__all__" && (
                    <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 8, lineHeight: 1.5 }}>※ 請求書は会社ごとに作るのが基本です。まとめると自分の控え用になります。</div>
                  )}
                </>
              )}
              <button
                data-tour="make-invoice"
                onClick={() => setShowPdfPreview(true)}
                style={{ marginTop: companyList.length > 1 ? 12 : 0, width: "100%", background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 12, padding: "14px", color: "#1C1F26", fontSize: 15, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, cursor: "pointer" }}
              >
                <FileText size={17} />{selectedCompany === "__all__" ? "まとめた請求書を作る" : `${selectedCompany} の請求書を作る`}
              </button>
              <button
                onClick={() => setShowProfileEdit(true)}
                style={{ marginTop: 8, width: "100%", background: "none", border: "none", padding: "6px", color: "var(--text3)", fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, cursor: "pointer" }}
              >
                <Pencil size={12} />発行者名・振込先・登録番号・締め日の設定
              </button>
            </div>

            <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, marginBottom: 16 }}>
              <div style={{ color: "var(--text3)", fontSize: 11, fontWeight: 700, marginBottom: 8 }}>会社ごとの請求額・入金</div>
              {byCompany.map(([c, sm]) => (
                <div key={c} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 0", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ color: "var(--text2)", fontSize: 13, display: "flex", alignItems: "center", gap: 6 }}>
                      <ColorDot name={c} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c}</span>
                      {isPaid(c) && <span style={{ color: "var(--green)", fontSize: 10, fontWeight: 800, border: "1px solid var(--green)", borderRadius: 5, padding: "1px 5px", flexShrink: 0 }}>入金済</span>}
                    </div>
                    {sm.taxTotal > 0 && <div style={smallLine}>うち消費税 {yen(sm.taxTotal)}</div>}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    <span style={{ color: "var(--text)", fontSize: 14, fontWeight: 700 }}>{yen(sm.total)}</span>
                    <button
                      onClick={() => togglePaid(c)}
                      style={{
                        background: isPaid(c) ? "var(--green)" : "var(--line)", border: "none", borderRadius: 6,
                        color: isPaid(c) ? "#1C1F26" : "var(--text2)", fontSize: 11, fontWeight: 700, padding: "6px 9px", cursor: "pointer",
                      }}
                    >
                      {isPaid(c) ? "取消" : "入金済にする"}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ color: "var(--text3)", fontSize: 11, fontWeight: 700, marginBottom: 8 }}>明細（{jobRows.length}件）</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {jobRows.map(({ date, job: j }, i) => {
                const pt = [j, ...(j.extraPeople || [])].map(personParts).reduce((a, b) => ({ ninku: a.ninku + b.ninku, overtime: a.overtime + b.overtime, transport: a.transport + b.transport, highway: a.highway + b.highway, expense: a.expense + b.expense }));
                const people = [j.personName, ...(j.extraPeople || []).map((p) => p.name)].filter(Boolean);
                return (
                  <button
                    key={i}
                    onClick={() => onOpenDate(date)}
                    style={{ width: "100%", textAlign: "left", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "10px 12px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, cursor: "pointer" }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 700 }}>
                        {dateLabelOf(date)}　{j.company || "（会社未設定）"}{j.site ? `　${j.site}` : ""}
                      </div>
                      {people.length > 0 && <div style={{ color: "var(--text3)", fontSize: 11 }}>{people.join("・")}{(j.extraPeople || []).length > 0 ? `（${(j.extraPeople || []).length + 1}人）` : ""}</div>}
                      <div style={smallLine}>人工{yen(pt.ninku)}{pt.overtime > 0 ? ` ／ 残業${yen(pt.overtime)}` : ""}{pt.transport > 0 ? ` ／ 燃料費${yen(pt.transport)}` : ""}{pt.highway > 0 ? ` ／ 高速代${yen(pt.highway)}` : ""}{pt.expense > 0 ? ` ／ 諸経費${yen(pt.expense)}` : ""}</div>
                    </div>
                    <div style={{ color: "var(--accentText)", fontSize: 14, fontWeight: 800, flexShrink: 0 }}>{yen(jobTotal(j))}</div>
                  </button>
                );
              })}
            </div>
            <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 10, lineHeight: 1.6 }}>
              ※ 明細の金額は消費税込みの目安です。請求書では、インボイス制度のルールに合わせて会社ごとに消費税をまとめて計算します（1円未満切り捨て）。
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ------------------- PDFプレビュー画面(白い紙面イメージ・手入力で編集可) -------------------
// ------------------- 発行者名・振込先の設定画面 -------------------
// ------------------- 設定画面 -------------------
// ------------------- 関係先ノート（会社枠・個人枠） -------------------
const newRelId = () => String(Date.now() + Math.random());
const relCardStyle = { background: "var(--card)", border: "1px solid var(--line)", borderRadius: 14, padding: 13, marginBottom: 10 };
const relSmallBtn = { background: "none", border: "none", cursor: "pointer", padding: 4, display: "flex", alignItems: "center" };

function RelNumPresets({ values, onRemove, input, setInput, onAdd, placeholder }) {
  return (
    <div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {values.map((v) => (
          <div key={v} style={{ display: "flex", alignItems: "center", gap: 2, background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 12, padding: "6px 4px 6px 11px", color: "var(--text2)", fontSize: 12, fontWeight: 700 }}>
            {yen(v)}
            <button onClick={() => onRemove(v)} style={relSmallBtn}><X size={13} color="var(--text3)" /></button>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <input
          type="text" inputMode="numeric" value={input}
          onChange={(e) => setInput(e.target.value.replace(/[^0-9]/g, ""))}
          placeholder={placeholder}
          style={{ ...inputStyle, flex: 1, minWidth: 0, boxSizing: "border-box" }}
        />
        <button onClick={onAdd} style={{ ...modalBtnStyle, marginTop: 0, width: "auto", padding: "0 14px" }}>追加</button>
      </div>
    </div>
  );
}

function RelCompanyDetail({ company, onChange, onDelete, onBack }) {
  const [person, setPerson] = useState({ name: "", role: "", phone: "" });
  const [ninkuInput, setNinkuInput] = useState("");
  const [overInput, setOverInput] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const people = company.people || [];
  const ninkuList = company.ninkuPresets || [];
  const overList = company.overtimeRatePresets || [];

  const addPerson = () => {
    if (!person.name.trim() && !person.phone.trim()) return;
    onChange({ people: [...people, { id: newRelId(), name: person.name.trim(), role: person.role.trim(), phone: person.phone.trim() }] });
    setPerson({ name: "", role: "", phone: "" });
  };
  const addPreset = (key, list, str, setStr) => {
    const v = Number(str.replace(/[^0-9]/g, ""));
    if (!v) return;
    if (!list.includes(v)) onChange({ [key]: [...list, v] });
    setStr("");
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>{company.name || "会社"}</div>
        </div>

        <Section label="会社名">
          <ManualInput placeholder="会社名" value={company.name || ""} onChange={(v) => onChange({ name: v })} />
        </Section>

        <Section label="何をしている会社？">
          <textarea
            value={company.what || ""}
            onChange={(e) => onChange({ what: e.target.value })}
            placeholder="例: 内装工事・解体。都内のマンション現場が多い"
            rows={2}
            style={relTextareaStyle}
          />
        </Section>

        <Section label="担当者">
          {people.map((p) => (
            <div key={p.id} style={relCardStyle}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <div>
                  <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 800 }}>
                    {p.name || "（名前なし）"}
                    {p.role ? <span style={{ color: "var(--text3)", fontSize: 12, fontWeight: 500 }}>　{p.role}</span> : null}
                  </div>
                  {p.phone && (
                    <a href={`tel:${p.phone.replace(/[^0-9+]/g, "")}`} style={{ color: "var(--green)", fontSize: 14, fontWeight: 700, textDecoration: "none" }}>
                      📞 {p.phone}
                    </a>
                  )}
                </div>
                <button onClick={() => onChange({ people: people.filter((x) => x.id !== p.id) })} style={relSmallBtn}>
                  <Trash2 size={15} color="var(--text3)" />
                </button>
              </div>
            </div>
          ))}
          <div style={{ ...relCardStyle, borderStyle: "dashed" }}>
            <ManualInput placeholder="名前" value={person.name} onChange={(v) => setPerson({ ...person, name: v })} />
            <div style={{ marginTop: 8 }}>
              <ManualInput placeholder="役職（例: 現場監督）" value={person.role} onChange={(v) => setPerson({ ...person, role: v })} />
            </div>
            <div style={{ marginTop: 8 }}>
              <ManualInput placeholder="電話番号（例: 090-1234-5678）" value={person.phone} onChange={(v) => setPerson({ ...person, phone: v })} />
            </div>
            <button onClick={addPerson} style={{ ...modalBtnStyle, marginTop: 10 }}>担当者を追加</button>
          </div>
        </Section>

        <Section label="人工プリセット（1日あたり）">
          <RelNumPresets
            values={ninkuList}
            onRemove={(v) => onChange({ ninkuPresets: ninkuList.filter((x) => x !== v) })}
            input={ninkuInput}
            setInput={setNinkuInput}
            onAdd={() => addPreset("ninkuPresets", ninkuList, ninkuInput, setNinkuInput)}
            placeholder="金額（例: 25000）"
          />
        </Section>

        <Section label="残業単価プリセット（時給）">
          <RelNumPresets
            values={overList}
            onRemove={(v) => onChange({ overtimeRatePresets: overList.filter((x) => x !== v) })}
            input={overInput}
            setInput={setOverInput}
            onAdd={() => addPreset("overtimeRatePresets", overList, overInput, setOverInput)}
            placeholder="時給（例: 2500）"
          />
        </Section>

        <Section label="メモ">
          <textarea
            value={company.memo || ""}
            onChange={(e) => onChange({ memo: e.target.value })}
            placeholder="支払い条件、請求書の出し方など"
            rows={3}
            style={relTextareaStyle}
          />
        </Section>

        <div style={{ marginTop: 24 }}>
          {!confirmDelete ? (
            <button onClick={() => setConfirmDelete(true)} style={{ ...modalBtnStyle, background: "none", border: "1px solid var(--red)", color: "var(--red)" }}>
              この会社を削除
            </button>
          ) : (
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setConfirmDelete(false)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>やめる</button>
              <button onClick={onDelete} style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>本当に削除</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RelPersonRow({ person, onChange, onDelete }) {
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <div style={{ ...relCardStyle, cursor: "pointer" }} onClick={() => setEditing(true)}>
        <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 800 }}>{person.name || "（名前なし）"}</div>
        {person.phone && (
          <a href={`tel:${person.phone.replace(/[^0-9+]/g, "")}`} onClick={(e) => e.stopPropagation()} style={{ display: "inline-block", marginTop: 4, color: "var(--green)", fontSize: 14, fontWeight: 700, textDecoration: "none" }}>
            📞 {person.phone}
          </a>
        )}
        {person.memo && <div style={{ color: "var(--text3)", fontSize: 12, marginTop: 6, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{person.memo}</div>}
      </div>
    );
  }
  return (
    <div style={relCardStyle}>
      <ManualInput placeholder="名前" value={person.name || ""} onChange={(v) => onChange({ name: v })} />
      <div style={{ marginTop: 8 }}>
        <ManualInput placeholder="電話番号（例: 090-1234-5678）" value={person.phone || ""} onChange={(v) => onChange({ phone: v })} />
      </div>
      <textarea
        value={person.memo || ""}
        onChange={(e) => onChange({ memo: e.target.value })}
        placeholder="メモ（どんな人か、何の知り合いか など）"
        rows={2}
        style={{ ...relTextareaStyle, marginTop: 8 }}
      />
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button onClick={() => setEditing(false)} style={{ ...modalBtnStyle, marginTop: 0 }}>完了</button>
        <button onClick={onDelete} style={{ ...modalBtnStyle, marginTop: 0, background: "none", border: "1px solid var(--red)", color: "var(--red)" }}>削除</button>
      </div>
    </div>
  );
}

function RelationsView({ relations, setRelations, onBack, entries = {}, onRemoveCompany }) {
  const [tab, setTab] = useState("company");
  const [editing, setEditing] = useState(false);
  const [removeTarget, setRemoveTarget] = useState(null);
  const jobCountOf = (name) => Object.values(entries).reduce((n, arr) => n + (arr || []).filter((j) => j.company === name).length, 0);
  const removeRelCompany = (c, withJobs) => {
    setRelations((prev) => ({ ...prev, companies: (prev.companies || []).filter((x) => x.id !== c.id) }));
    if (c.name && onRemoveCompany) onRemoveCompany(c.name, withJobs);
    setRemoveTarget(null);
  };
  const [openId, setOpenId] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [addName, setAddName] = useState("");
  const [addSub, setAddSub] = useState("");
  const companies = relations.companies || [];
  const persons = relations.persons || [];
  const setCompanies = (fn) => setRelations((prev) => ({ ...prev, companies: fn(prev.companies || []) }));
  const setPersons = (fn) => setRelations((prev) => ({ ...prev, persons: fn(prev.persons || []) }));
  const openCompany = companies.find((c) => c.id === openId);

  const addItem = () => {
    if (!addName.trim()) return;
    if (tab === "company") {
      const c = { id: newRelId(), name: addName.trim(), what: addSub.trim(), memo: "", people: [], ninkuPresets: [], overtimeRatePresets: [] };
      setCompanies((list) => [...list, c]);
      setOpenId(c.id);
    } else {
      setPersons((list) => [...list, { id: newRelId(), name: addName.trim(), phone: addSub.trim(), memo: "" }]);
    }
    setAddName("");
    setAddSub("");
    setShowAdd(false);
  };

  if (openCompany) {
    return (
      <RelCompanyDetail
        company={openCompany}
        onChange={(patch) => setCompanies((list) => list.map((c) => (c.id === openCompany.id ? { ...c, ...patch } : c)))}
        onDelete={() => { setCompanies((list) => list.filter((c) => c.id !== openCompany.id)); setOpenId(null); }}
        onBack={() => setOpenId(null)}
      />
    );
  }

  const isEmpty = tab === "company" ? companies.length === 0 : persons.length === 0;

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800, flex: 1 }}>関係先ノート</div>
          <button
            onClick={() => setEditing((v) => !v)}
            style={{ background: editing ? "#F5A623" : "var(--card)", border: "1px solid #F5A623", borderRadius: 10, padding: "6px 14px", color: editing ? "#1C1F26" : "var(--accentText)", fontSize: 13, fontWeight: 800, cursor: "pointer" }}
          >
            {editing ? "完了" : "編集"}
          </button>
        </div>

        <ChipRow>
          <Chip active={tab === "company"} onClick={() => setTab("company")}>会社枠（{companies.length}）</Chip>
          <Chip active={tab === "person"} onClick={() => setTab("person")}>個人枠（{persons.length}）</Chip>
        </ChipRow>
        <div style={{ color: "var(--text3)", fontSize: 11, margin: "10px 0 14px", lineHeight: 1.6 }}>
          {tab === "company"
            ? "会社ごとに、担当者・何をしている会社か・人工などをまとめます。"
            : "会社に属さない知り合いなどを登録します。会社枠の担当者とは自動では連動しません。"}
        </div>

        {tab === "company" && companies.map((c) => (
          <div key={c.id} onClick={() => (editing ? null : setOpenId(c.id))} style={{ ...relCardStyle, cursor: editing ? "default" : "pointer", position: "relative" }}>
            {editing && (
              <button
                onClick={(e) => { e.stopPropagation(); setRemoveTarget(c); }}
                style={{ position: "absolute", top: 10, right: 10, background: "var(--red)", border: "none", borderRadius: 8, padding: "5px 12px", color: "var(--text)", fontSize: 12, fontWeight: 800, cursor: "pointer" }}
              >
                削除
              </button>
            )}
            <div style={{ color: "var(--text)", fontSize: 16, fontWeight: 800, paddingRight: editing ? 60 : 0 }}>{c.name || "（名前なし）"}</div>
            {c.what && <div style={{ color: "var(--text2)", fontSize: 12, marginTop: 4, lineHeight: 1.5 }}>{c.what}</div>}
            <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 8 }}>
              担当 {(c.people || []).length}人{(c.ninkuPresets || []).length > 0 ? `　人工 ${yen(c.ninkuPresets[0])}〜` : ""}
            </div>
          </div>
        ))}

        {tab === "person" && persons.map((p) => (
          <RelPersonRow
            key={p.id}
            person={p}
            onChange={(patch) => setPersons((list) => list.map((x) => (x.id === p.id ? { ...x, ...patch } : x)))}
            onDelete={() => setPersons((list) => list.filter((x) => x.id !== p.id))}
          />
        ))}

        {isEmpty && <div style={{ color: "var(--text3)", fontSize: 13, textAlign: "center", padding: "24px 0" }}>まだ登録がありません</div>}

        <button
          onClick={() => setShowAdd(true)}
          style={{ width: "100%", marginTop: 6, padding: "14px", borderRadius: 14, border: "1px dashed #F5A623", background: "var(--card)", color: "var(--accentText)", fontWeight: 800, fontSize: 14, cursor: "pointer" }}
        >
          ＋ {tab === "company" ? "会社を追加" : "個人を追加"}
        </button>
      </div>

      {removeTarget && (() => {
        const n = removeTarget.name ? jobCountOf(removeTarget.name) : 0;
        const btn = { flex: 1, borderRadius: 10, padding: "11px", fontWeight: 700, fontSize: 13, cursor: "pointer" };
        return (
          <Modal onClose={() => setRemoveTarget(null)}>
            <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>「{removeTarget.name || "（名前なし）"}」を消しますか？</div>
            <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 14, lineHeight: 1.7 }}>
              {n > 0 ? `この会社の仕事が${n}件あります。どちらかを選んでください。担当者のメモなど、ノートの内容も消えます。` : "ノートの内容（担当者・メモなど）も消えます。元に戻せません。"}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {n > 0 && (
                <button onClick={() => removeRelCompany(removeTarget, true)} style={{ ...btn, background: "var(--red)", border: "none", color: "var(--text)" }}>仕事（{n}件）ごと消す</button>
              )}
              <button onClick={() => removeRelCompany(removeTarget, false)} style={{ ...btn, background: n > 0 ? "var(--card)" : "var(--red)", border: n > 0 ? "1px solid var(--line)" : "none", color: "var(--text)" }}>
                {n > 0 ? "仕事は残して、会社名だけ空にする" : "消す"}
              </button>
              <button onClick={() => setRemoveTarget(null)} style={{ ...btn, background: "none", border: "1px solid var(--line)", color: "var(--text2)" }}>キャンセル</button>
            </div>
          </Modal>
        );
      })()}

      {showAdd && (
        <Modal onClose={() => setShowAdd(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 12 }}>{tab === "company" ? "会社を追加" : "個人を追加"}</div>
          <ManualInput placeholder={tab === "company" ? "会社名" : "名前"} value={addName} onChange={setAddName} />
          <div style={{ marginTop: 8 }}>
            <ManualInput placeholder={tab === "company" ? "何をしている会社？（任意）" : "電話番号（任意）"} value={addSub} onChange={setAddSub} />
          </div>
          <button onClick={addItem} style={{ ...modalBtnStyle, marginTop: 14 }}>追加する</button>
        </Modal>
      )}
    </div>
  );
}

function SettingsView({ pdfLayout, setPdfLayout, alwaysTaxEnabled, setAlwaysTaxEnabled, alwaysTaxRate, setAlwaysTaxRate, onBack, askAddRelations, setAskAddRelations, onLogout, onBackToAdmin, syncState, onExport, onImport, taxCats, setTaxCats, onShowTutorial, autoOvertime, setAutoOvertime, lockScreen, setLockScreen, userId, allCompanies = [], companyColors = {}, setCompanyColors, onResetAll }) {
  const [colorOpenFor, setColorOpenFor] = useState(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [themePref, setThemePref] = useState(readThemePref());
  const changeTheme = (v) => { setThemePref(v); try { localStorage.setItem(THEME_KEY, v); } catch (e) { /* 無視 */ } applyTheme(v); };
  const [lockMsg, setLockMsg] = useState("");
  const [lockBusy, setLockBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const feedUrl = lockScreen && lockScreen.token ? `${CALENDAR_FEED_BASE}?token=${lockScreen.token}` : "";
  const webcalUrl = feedUrl.replace(/^https:/, "webcal:");
  const turnLockOn = async () => {
    if (!userId) return;
    setLockBusy(true);
    setLockMsg("");
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const { error } = await supabase.from("calendar_feeds").upsert({ user_id: userId, token });
    setLockBusy(false);
    if (error) {
      setLockMsg(navigator.onLine ? "まだ準備ができていません（Supabaseの設定が必要です）。" : "電波のある所でオンにしてください。");
      return;
    }
    setLockScreen((prev) => ({ ...prev, enabled: true, token }));
  };
  const turnLockOff = async () => {
    setLockBusy(true);
    if (userId) await supabase.from("calendar_feeds").delete().eq("user_id", userId);
    setLockBusy(false);
    setLockScreen((prev) => ({ ...prev, enabled: false, token: null }));
    setLockMsg("オフにしました。iPhoneの「設定 → アプリ → カレンダー → カレンダーアカウント」から、照会カレンダー「現場帳」を削除すると、カレンダーからも消えます。");
  };
  const copyFeed = async () => {
    try { await navigator.clipboard.writeText(feedUrl); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch (e) { /* 無視 */ }
  };
  const [rateStr, setRateStr] = useState(String(alwaysTaxRate || 10));
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [showLegal, setShowLegal] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState("");
  const [pendingRestore, setPendingRestore] = useState(null);
  const [pwMsg, setPwMsg] = useState("");
  const fileRef = useRef(null);
  const syncLabel = { off: "—", syncing: "保存中…", ok: "クラウドに保存済み", error: "クラウド保存に失敗（あとで自動で再試行）", unavailable: "クラウド保存は準備中（この端末には保存されています）" }[syncState || "off"];
  const pickFile = (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const d = JSON.parse(String(r.result));
        if (!d || typeof d.entries !== "object") throw new Error("x");
        setPendingRestore(String(r.result));
        setRestoreMsg("");
      } catch (err) {
        setRestoreMsg("このファイルは現場帳のバックアップではないようです。");
      }
    };
    r.readAsText(f);
  };
  const sendPwMail = async () => {
    setPwMsg("送信中…");
    const { data } = await supabase.auth.getUser();
    const em = data && data.user && data.user.email;
    if (!em) { setPwMsg("メールアドレスを取得できませんでした。"); return; }
    const { error } = await supabase.auth.resetPasswordForEmail(em, { redirectTo: window.location.origin });
    setPwMsg(error ? "送信できませんでした：" + error.message : em + " に変更用のメールを送りました。メールのリンクから新しいパスワードを設定してください。");
  };
  if (showLegal) return <LegalView onBack={() => setShowLegal(false)} />;
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>設定</div>
        </div>

        <Section label="担当者を関係先ノートに追加する確認">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10 }}>
            仕事入力で新しい担当者名を入れた時に、関係先ノートへの追加を聞くかどうか。
          </div>
          <Chip active={askAddRelations} onClick={() => setAskAddRelations((v) => !v)}>確認を出す{askAddRelations ? "✓" : ""}</Chip>
        </Section>

        <Section label="いつも消費税をかける">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10 }}>
            ONにすると、新しく入力する仕事すべてに、毎回ボタンを押さなくても自動で消費税がかかるようになります（どの項目にかけるかは下で選べます）。すでに入力済みの仕事には影響しません。
          </div>
          <Chip active={alwaysTaxEnabled} onClick={() => setAlwaysTaxEnabled((v) => !v)}>常に消費税をかける{alwaysTaxEnabled ? "✓" : ""}</Chip>
          {alwaysTaxEnabled && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 10 }}>
              <input
                type="text" inputMode="numeric" value={rateStr}
                onChange={(e) => {
                  const v = e.target.value.replace(/[^0-9]/g, "");
                  setRateStr(v);
                  setAlwaysTaxRate(Number(v || 0));
                }}
                style={{ ...inputStyle, width: 70, boxSizing: "border-box" }}
              />
              <span style={{ color: "var(--text3)", fontSize: 12 }}>%</span>
            </div>
          )}
        </Section>

        <Section label="取引先の色">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10, lineHeight: 1.6 }}>
            カレンダーや一覧で、取引先ごとに色が付きます。新しい取引先には自動で色が付きます。色の丸をタップすると変えられます。
          </div>
          {allCompanies.length === 0 && <div style={{ color: "var(--text4)", fontSize: 12 }}>まだ取引先がありません</div>}
          {allCompanies.length > 1 && (
            <button
              onClick={() => { const next = {}; allCompanies.forEach((c, i) => { next[c] = COMPANY_PALETTE[i % COMPANY_PALETTE.length]; }); setCompanyColors(next); }}
              style={{ marginBottom: 8, background: "none", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 12px", color: "var(--text2)", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
            >
              色を見やすく自動で振り直す
            </button>
          )}
          {allCompanies.map((c) => (
            <div key={c} style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }}>
              <button
                onClick={() => setColorOpenFor(colorOpenFor === c ? null : c)}
                style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left" }}
              >
                <span style={{ width: 22, height: 22, borderRadius: 11, background: companyColors[c] || "#8A8F9C", flexShrink: 0, border: "2px solid var(--card)", boxShadow: "0 0 0 1px var(--line)" }} />
                <span style={{ color: "var(--text)", fontSize: 14, fontWeight: 700, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c}</span>
                <span style={{ color: "var(--text4)", fontSize: 11 }}>{colorOpenFor === c ? "閉じる" : "色を変える"}</span>
              </button>
              {colorOpenFor === c && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 10, paddingLeft: 32 }}>
                  {COMPANY_PALETTE.map((col) => (
                    <button
                      key={col}
                      aria-label="この色にする"
                      onClick={() => { setCompanyColors((prev) => ({ ...prev, [c]: col })); setColorOpenFor(null); }}
                      style={{ width: 30, height: 30, borderRadius: 15, background: col, cursor: "pointer", border: companyColors[c] === col ? "3px solid var(--text)" : "3px solid transparent", boxShadow: "0 0 0 1px var(--line)" }}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
        </Section>

        <Section label="画面の色">
          <ChipRow>
            {[["dark", "ダーク（黒）"], ["light", "ライト（白）"], ["auto", "iPhoneに合わせる"]].map(([v, l]) => (
              <Chip key={v} active={themePref === v} onClick={() => changeTheme(v)}>{l}</Chip>
            ))}
          </ChipRow>
          <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 8 }}>「iPhoneに合わせる」は、iPhoneのダークモード設定に合わせて自動で切り替わります。</div>
        </Section>

        <Section label="予定をiPhoneのカレンダーに自動で追加（ロック画面に表示）">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10, lineHeight: 1.6 }}>
            オンにすると、現場帳に入れた予定がいつも自動でiPhoneの「カレンダー」に入ります（1日ずつ入れる必要はありません）。現場名・住所・時間がカレンダーに入り、ロック画面のカレンダーウィジェットや通知に出るようになります。予定を変えると、カレンダーにも自動で反映されます（反映まで少し時間がかかります）。
          </div>
          <ChipRow>
            <Chip active={!!lockScreen.enabled} onClick={() => !lockBusy && !lockScreen.enabled && turnLockOn()}>オン</Chip>
            <Chip active={!lockScreen.enabled} onClick={() => !lockBusy && lockScreen.enabled && turnLockOff()}>オフ</Chip>
          </ChipRow>
          {lockBusy && <div style={{ color: "var(--text3)", fontSize: 12, marginTop: 8 }}>設定中…</div>}
          {lockMsg && <div style={{ color: "var(--warn)", fontSize: 12, marginTop: 8, lineHeight: 1.6 }}>{lockMsg}</div>}
          {lockScreen.enabled && lockScreen.token && (
            <div style={{ marginTop: 12 }}>
              <div style={{ color: "var(--text2)", fontSize: 12, fontWeight: 700, marginBottom: 6 }}>通知（ロック画面に出ます）</div>
              <ChipRow>
                {[["0", "なし"], ["30", "30分前"], ["60", "1時間前"], ["120", "2時間前"], ["eve", "前日の夜8時"]].map(([v, l]) => (
                  <Chip key={v} active={lockScreen.alarm === v} onClick={() => setLockScreen((prev) => ({ ...prev, alarm: v }))}>{l}</Chip>
                ))}
              </ChipRow>
              <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 6 }}>時間を入れていない日は、その日の朝6時に通知します。</div>
              <a
                href={webcalUrl}
                style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 14, background: "#F5A623", borderRadius: 12, padding: "13px", color: "#1C1F26", fontSize: 14, fontWeight: 800, textDecoration: "none" }}
              >
                <CalendarPlus size={17} /> iPhoneのカレンダーに追加する（最初の1回だけ）
              </a>
              <div style={{ background: "var(--bg)", borderRadius: 10, padding: 12, marginTop: 10, color: "var(--text2)", fontSize: 12, lineHeight: 1.8 }}>
                <div style={{ fontWeight: 800, marginBottom: 4 }}>やり方</div>
                ① 上のボタンを押す<br />
                ② 確認の画面が出たら、「追加」を押す（「照会」「購読」と出ても、お金はかかりません。名前は「現場帳」のままでOK）<br />
                ③ ロック画面を長押し →「カスタマイズ」→ ロック画面 → ウィジェットに「カレンダー」を追加<br />
                <span style={{ color: "var(--text3)" }}>※ 反映が遅い時は、iPhoneの「設定 → アプリ → カレンダー → カレンダーアカウント → 照会カレンダー」で更新の間隔を確認してください。</span>
              </div>
              <button onClick={copyFeed} style={{ marginTop: 8, background: "none", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 12px", color: "var(--text2)", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                {copied ? "コピーしました" : "うまくいかない時：登録用のURLをコピー"}
              </button>
              <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 6, lineHeight: 1.6 }}>
                コピーしたURLは「設定 → アプリ → カレンダー → カレンダーアカウント → アカウントを追加 → その他 → 照会するカレンダーを追加」に貼り付けても登録できます。このURLは他の人に教えないでください。
              </div>
            </div>
          )}
        </Section>

        <Section label="終了時刻から残業を自動で入れる">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10, lineHeight: 1.6 }}>
            オンにすると、仕事の「時間」で終了時刻を入れた時に、定時を過ぎた分を残業時間に自動で入れます（あとから手で直せます）。
          </div>
          <ChipRow>
            <Chip active={!!autoOvertime.enabled} onClick={() => setAutoOvertime((prev) => ({ ...prev, enabled: true }))}>オン</Chip>
            <Chip active={!autoOvertime.enabled} onClick={() => setAutoOvertime((prev) => ({ ...prev, enabled: false }))}>オフ</Chip>
          </ChipRow>
          {autoOvertime.enabled && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
              <span style={{ color: "var(--text2)", fontSize: 13 }}>定時</span>
              <input type="time" value={autoOvertime.endOfDay} onChange={(e) => setAutoOvertime((prev) => ({ ...prev, endOfDay: e.target.value || "17:00" }))} style={{ ...inputStyle, width: 130, boxSizing: "border-box", fontSize: 16 }} />
            </div>
          )}
        </Section>

        <Section label="消費税をかける項目">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10, lineHeight: 1.6 }}>
            「消費税をかける」をONにした仕事で、どの項目に消費税をかけるかを選びます。高速代や電車代などを領収書の金額どおりに「立替」として請求する時は、消費税をのせないのが一般的です（初期設定は燃料費・高速代が対象外）。距離×単価で計算した燃料費を料金として請求する時など、取引先と決めた方法に合わせてください。
          </div>
          <ChipRow>
            {Object.keys(TAX_CAT_LABELS).map((k) => (
              <Chip key={k} active={!!taxCats[k]} onClick={() => setTaxCats((prev) => ({ ...prev, [k]: !prev[k] }))}>{TAX_CAT_LABELS[k]}{taxCats[k] ? "✓" : ""}</Chip>
            ))}
          </ChipRow>
          <div style={{ color: "var(--text4)", fontSize: 11, marginTop: 10, lineHeight: 1.6 }}>
            請求書の消費税は、インボイス制度のルールどおり、1枚の請求書ごとに税率ごとにまとめて計算し、1円未満は切り捨てます。
          </div>
        </Section>

        <Section label="請求書（PDF）の向き">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10 }}>
            縦表示は今まで通り、日付が縦に並ぶ形です。横表示にすると、日付が横に並び、人工・残業代・諸経費などが縦に並ぶ形になります。1度選んだ後、自動で元に戻ることはありません。
          </div>
          <ChipRow>
            <Chip active={pdfLayout === "portrait"} onClick={() => setPdfLayout("portrait")}>縦表示（今まで通り）</Chip>
            <Chip active={pdfLayout === "landscape"} onClick={() => setPdfLayout("landscape")}>横表示</Chip>
          </ChipRow>
        </Section>

        <Section label="データのバックアップ">
          <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10, lineHeight: 1.6 }}>
            クラウド状態：<span style={{ color: syncState === "ok" ? "var(--green)" : "var(--text2)" }}>{syncLabel}</span><br />
            念のため、データをファイルに書き出して保管することもできます。復元すると今のデータはバックアップの内容に置き換わります。
          </div>
          <ChipRow>
            <Chip active={false} onClick={onExport}>データを書き出す</Chip>
            <Chip active={false} onClick={() => fileRef.current && fileRef.current.click()}>ファイルから復元</Chip>
          </ChipRow>
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
            <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 8, lineHeight: 1.6 }}>
              テストで入れた予定や取引先を、まとめて消したい時に使います。請求元の情報（会社名・振込先など）と設定は残ります。
            </div>
            <button onClick={() => setConfirmReset(true)} style={{ background: "none", border: "1px solid var(--red)", borderRadius: 10, padding: "9px 14px", color: "var(--red)", fontSize: 12, fontWeight: 800, cursor: "pointer" }}>
              予定と登録を全部消す
            </button>
          </div>
          {confirmReset && (
            <Modal onClose={() => setConfirmReset(false)}>
              <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>全部消しますか？</div>
              <div style={{ color: "var(--text3)", fontSize: 12, marginBottom: 16, lineHeight: 1.7 }}>
                すべての予定、取引先、現場名などの登録を消します。元に戻せません。心配な時は、先に「データを書き出す」で保管してください。
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => setConfirmReset(false)} style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px", color: "var(--text2)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>キャンセル</button>
                <button onClick={() => { onResetAll(); setConfirmReset(false); }} style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "11px", color: "var(--text)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>全部消す</button>
              </div>
            </Modal>
          )}
          <input ref={fileRef} type="file" accept=".json,application/json" onChange={pickFile} style={{ display: "none" }} />
          {restoreMsg && <div style={{ color: "var(--red)", fontSize: 12, marginTop: 8 }}>{restoreMsg}</div>}
          {pendingRestore && (
            <div style={{ marginTop: 10, background: "var(--card)", border: "1px solid #F5A623", borderRadius: 10, padding: 12 }}>
              <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 700, marginBottom: 8 }}>今のデータを、このファイルの内容に置き換えますか？</div>
              <ChipRow>
                <Chip active onClick={() => { try { onImport(pendingRestore); setRestoreMsg("復元しました。"); } catch (e) { setRestoreMsg("復元に失敗しました：" + e.message); } setPendingRestore(null); }}>置き換える</Chip>
                <Chip active={false} onClick={() => setPendingRestore(null)}>やめる</Chip>
              </ChipRow>
            </div>
          )}
        </Section>

        {onLogout && (
          <Section label="パスワードの変更">
            <div style={{ color: "var(--text3)", fontSize: 11, marginBottom: 10 }}>登録のメールアドレスに、変更用のリンクを送ります。</div>
            <Chip active={false} onClick={sendPwMail}>変更用メールを送る</Chip>
            {pwMsg && <div style={{ color: "var(--text2)", fontSize: 12, marginTop: 8, lineHeight: 1.6 }}>{pwMsg}</div>}
          </Section>
        )}

        <Section label="使い方の案内">
          <Chip active={false} onClick={onShowTutorial}>はじめの案内をもう一度見る</Chip>
        </Section>

        <Section label="規約・使い方">
          <button
            onClick={() => setShowLegal(true)}
            style={{ width: "100%", textAlign: "left", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: "12px 14px", color: "var(--text2)", fontSize: 14, fontWeight: 700, cursor: "pointer" }}
          >
            使い方・利用規約・プライバシー・特商法表記
          </button>
        </Section>

        {onLogout && (
          <Section label="アカウント">
            {onBackToAdmin && (
              <button
                onClick={onBackToAdmin}
                style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: "12px 14px", color: "var(--accentText)", fontSize: 14, fontWeight: 700, cursor: "pointer", marginBottom: 10 }}
              >
                <ChevronLeft size={16} />
                管理画面に戻る
              </button>
            )}
            <button
              onClick={() => setConfirmLogout(true)}
              style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", background: "var(--card)", border: "1px solid var(--line)", borderRadius: 12, padding: "12px 14px", color: "var(--red)", fontSize: 14, fontWeight: 700, cursor: "pointer" }}
            >
              <LogOut size={16} />
              ログアウトする
            </button>
          </Section>
        )}
      </div>

      {confirmLogout && (
        <Modal onClose={() => setConfirmLogout(false)}>
          <div style={{ color: "var(--text)", fontSize: 15, fontWeight: 700, marginBottom: 14 }}>ログアウトしますか？</div>
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={() => setConfirmLogout(false)} style={{ flex: 1, background: "var(--card2)", border: "none", borderRadius: 10, padding: "12px 0", color: "var(--text)", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>キャンセル</button>
            <button onClick={onLogout} style={{ flex: 1, background: "var(--red)", border: "none", borderRadius: 10, padding: "12px 0", color: "var(--text)", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>ログアウト</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ProfileEditView({ profile, setProfile, onBack }) {
  const [issuerName, setIssuerName] = useState(profile?.issuerName || "");
  const [bankInfo, setBankInfo] = useState(profile?.bankInfo || "");
  const [closingDay, setClosingDay] = useState(profile?.closingDay || "末日");
  const [invoiceNumber, setInvoiceNumber] = useState(profile?.invoiceNumber || "");
  const [saved, setSaved] = useState(false);

  const closingPresets = ["10日", "15日", "20日", "25日", "末日"];
  const isCustom = closingDay && !closingPresets.includes(closingDay);

  const save = () => {
    setProfile({ issuerName, bankInfo, closingDay, invoiceNumber });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>請求書の設定</div>
        </div>
        <p style={{ color: "var(--text3)", fontSize: 12, marginBottom: 20, lineHeight: 1.6 }}>
          ここで登録しておくと、請求書のプレビューを開いた時に自動で入力された状態になります。プレビュー画面でも個別に修正できます。
        </p>

        <Section label="発行者名（自分の名前・屋号など）">
          <ManualInput placeholder="例: 田中電設 田中太郎（自分の屋号・名前）" value={issuerName} onChange={setIssuerName} />
        </Section>

        <Section label="登録番号（インボイス）">
          <ManualInput placeholder="例: T1234567890123" value={invoiceNumber} onChange={setInvoiceNumber} />
          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 6, lineHeight: 1.6 }}>
            インボイス（適格請求書発行事業者）の登録をしている人は、T＋13桁の番号を入れてください。入れると請求書に「登録番号」として載ります。登録していない人は空のままで大丈夫です。
          </div>
          {invoiceNumber.trim() && !/^T\d{13}$/.test(invoiceNumber.trim().replace(/[\s-]/g, "")) && (
            <div style={{ color: "var(--warn)", fontSize: 11, marginTop: 6 }}>※ 「T」と数字13桁の形になっているか確認してください</div>
          )}
        </Section>

        <Section label="締め日">
          <ChipRow>
            {closingPresets.map((d) => (
              <Chip key={d} active={closingDay === d} onClick={() => setClosingDay(d)}>{d}</Chip>
            ))}
          </ChipRow>
          <ManualInput
            placeholder="その他（例: 5日）"
            value={isCustom ? closingDay : ""}
            onChange={setClosingDay}
          />
          <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 6 }}>
            20日締めなら「前月21日〜当月20日」の分が、その月の請求になります。カレンダーの合計と請求書の期間も、この締め日に合わせて変わります。
          </div>
        </Section>

        <Section label="振込先">
          <textarea
            value={bankInfo}
            onChange={(e) => setBankInfo(e.target.value)}
            placeholder={"例:\n〇〇銀行 〇〇支店\n普通 1234567\n山田太郎"}
            style={{ ...inputStyle, width: "100%", minHeight: 100, resize: "vertical", boxSizing: "border-box" }}
          />
        </Section>

        <button
          onClick={save}
          style={{ marginTop: 20, width: "100%", background: "#F5A623", border: "none", borderRadius: 12, padding: "14px", color: "#1C1F26", fontSize: 15, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, cursor: "pointer" }}
        >
          <Check size={18} />保存する
        </button>
        {saved && <div style={{ marginTop: 10, color: "var(--green)", fontSize: 12, textAlign: "center" }}>✓ 保存しました</div>}
      </div>
    </div>
  );
}

// ------------------- PDF横表示テーブル(日付が横、項目が縦) -------------------
function PdfTableLandscape({ editableRows, updateRow, printFieldStyle, summary }) {
  const labelStyle = { border: "1px solid #ccc", padding: "5px 7px", background: "#EDEDED", fontWeight: 700, fontSize: 10, whiteSpace: "nowrap", verticalAlign: "top" };
  const cellStyle = { border: "1px solid #ccc", padding: 2, verticalAlign: "top" };

  const CHUNK_SIZE = 5; // 1ページに収める日付の件数(入りきらない分は次のページへ)。列を広めに取って改行を減らす
  const chunks = [];
  for (let i = 0; i < editableRows.length; i += CHUNK_SIZE) {
    chunks.push(editableRows.map((r, idx) => ({ r, idx })).slice(i, i + CHUNK_SIZE));
  }
  const labelColWidth = 11;
  const colWidth = (100 - labelColWidth) / CHUNK_SIZE;

  return (
    <div>
      {chunks.map((chunk, chunkIdx) => (
        <div key={chunkIdx} className="pdf-page-break">
        <table
          className="pdf-chunk"
          style={{ width: "100%", minWidth: 640, tableLayout: "fixed", borderCollapse: "collapse", fontSize: 9, marginBottom: 16 }}
        >
          <colgroup>
            <col style={{ width: `${labelColWidth}%` }} />
            {chunk.map((_, i) => <col key={i} style={{ width: `${colWidth}%` }} />)}
          </colgroup>
          <thead>
            <tr>
              <td style={labelStyle}>日にち</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={cellStyle}><AutoGrowInput value={r.dateLabel} onChange={(v) => updateRow(idx, "dateLabel", v)} style={printFieldStyle} /></td>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style={labelStyle}>名前</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={cellStyle}><AutoGrowInput value={r.nameLabel} onChange={(v) => updateRow(idx, "nameLabel", v)} style={printFieldStyle} /></td>
              ))}
            </tr>
            <tr>
              <td style={labelStyle}>現場名</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={cellStyle}><AutoGrowInput value={r.siteLabel} onChange={(v) => updateRow(idx, "siteLabel", v)} style={printFieldStyle} /></td>
              ))}
            </tr>
            <tr>
              <td style={labelStyle}>現場の住所</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={cellStyle}><AutoGrowInput value={r.addressLabel} onChange={(v) => updateRow(idx, "addressLabel", v)} style={{ ...printFieldStyle, fontSize: 8.5 }} /></td>
              ))}
            </tr>
            <tr>
              <td style={labelStyle}>人工</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={{ ...cellStyle, textAlign: "right" }}><AutoGrowInput value={String(r.ninku)} onChange={(v) => updateRow(idx, "ninku", v)} style={{ ...printFieldStyle, textAlign: "right" }} /></td>
              ))}
            </tr>
            <tr>
              <td style={labelStyle}>残業代</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={{ ...cellStyle, textAlign: "right" }}><AutoGrowInput value={String(r.overtime)} onChange={(v) => updateRow(idx, "overtime", v)} style={{ ...printFieldStyle, textAlign: "right" }} /></td>
              ))}
            </tr>
            <tr>
              <td style={labelStyle}>燃料費</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={{ ...cellStyle, textAlign: "right" }}>
                  <AutoGrowInput value={String(r.transport)} onChange={(v) => updateRow(idx, "transport", v)} style={{ ...printFieldStyle, textAlign: "right" }} />
                  {r.transports && r.transports.length > 0 && (
                    <div style={{ fontSize: 7, color: "#666", textAlign: "right", padding: "0 3px", lineHeight: 1.3, wordBreak: "break-word" }}>
                      {r.transports.map((t, ti) => (<div key={ti}>{t.memo || "移動"}：{yen(transportItemTotal(t))}</div>))}
                    </div>
                  )}
                </td>
              ))}
            </tr>
            <tr>
              <td style={labelStyle}>高速代</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={{ ...cellStyle, textAlign: "right" }}>
                  <AutoGrowInput value={String(r.highway)} onChange={(v) => updateRow(idx, "highway", v)} style={{ ...printFieldStyle, textAlign: "right" }} />
                  {r.highways && r.highways.length > 0 && (
                    <div style={{ fontSize: 7, color: "#666", textAlign: "right", padding: "0 3px", lineHeight: 1.3, wordBreak: "break-word" }}>
                      {r.highways.map((h, hi) => (<div key={hi}>{h.fromIC ? `${h.fromIC}IC〜${h.toIC}IC` : "高速代"}：{yen(highwayItemTotal(h))}</div>))}
                    </div>
                  )}
                </td>
              ))}
            </tr>
            <tr>
              <td style={labelStyle}>諸経費</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={{ ...cellStyle, textAlign: "right" }}>
                  <AutoGrowInput value={String(r.miscExpense)} onChange={(v) => updateRow(idx, "miscExpense", v)} style={{ ...printFieldStyle, textAlign: "right" }} />
                  {r.expenses && r.expenses.length > 0 && (
                    <div style={{ fontSize: 7, color: "#666", textAlign: "right", padding: "0 3px", lineHeight: 1.3, wordBreak: "break-word" }}>
                      {r.expenses.map((e, ei) => (<div key={ei}>{e.label}：{yen(e.amount)}</div>))}
                    </div>
                  )}
                </td>
              ))}
            </tr>
            <tr>
              <td style={{ ...labelStyle, background: "#F5F5F5" }}>金額(税抜)</td>
              {chunk.map(({ r, idx }) => (
                <td key={idx} style={{ ...cellStyle, textAlign: "right", fontWeight: 700, fontSize: 11, padding: "4px 5px" }}>{yen(r.total)}{r.taxRate > 0 ? <div style={{ fontSize: 8, color: "#666", fontWeight: 400 }}>{r.taxRate}%対象</div> : null}</td>
              ))}
            </tr>
            {chunkIdx === chunks.length - 1 && (
              <tr>
                <td colSpan={chunk.length + 1} style={{ ...labelStyle, textAlign: "right", background: "#F5F5F5" }}>明細合計（税抜） {yen(summary.subtotal)}</td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      ))}
    </div>
  );
}

function PdfPreview({ year, month, period, rows, companyLabel, profile, pdfLayout, onBack }) {
  const resolvedDay = Number(period.end.split("-")[2]); // 締め日(=請求期間の最終日)
  const [issuer, setIssuer] = useState(profile?.issuerName || "");
  const [invoiceNumber, setInvoiceNumber] = useState(profile?.invoiceNumber || "");
  const [clientName, setClientName] = useState(companyLabel || "");
  const [issueDate, setIssueDate] = useState(`${year}年${month}月${resolvedDay}日`);
  const [bankInfo, setBankInfo] = useState(profile?.bankInfo || "");
  const [note, setNote] = useState("");
  // 明細は表示用にコピーして手入力で修正できるようにする(保存データ自体は変更しない、印刷確認用の一時編集)
  const [editableRows, setEditableRows] = useState(
    rows.map((r) => ({
      ...r,
      dateLabel: dateLabelOf(r.date),
      nameLabel: r.name || "",
      siteLabel: r.site || "",
      addressLabel: r.siteAddress || "",
    }))
  );

  const updateRow = (idx, field, value) => {
    setEditableRows((prev) => {
      const next = [...prev];
      const isNum = ["ninku", "overtime", "transport", "highway", "miscExpense"].includes(field);
      const row = { ...next[idx], [field]: isNum ? Number(value.replace(/[^0-9]/g, "") || 0) : value };
      if (isNum) row.total = Number(row.ninku || 0) + Number(row.overtime || 0) + Number(row.transport || 0) + Number(row.highway || 0) + Number(row.miscExpense || 0);
      next[idx] = row;
      return next;
    });
  };

  const summary = calcInvoiceSummary(editableRows);
  const displayTotal = summary.total;
  const periodText = `${year}年${month}月分（${period.label}）`;

  const printFieldStyle = { border: "none", borderBottom: "1px dashed #ccc", background: "transparent", fontSize: 11, padding: "2px 3px", width: "100%", boxSizing: "border-box", color: "#000", minWidth: 0 };

  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState(null); // 確認画面用のPDF(blob URL)
  const [pdfFile, setPdfFile] = useState(null); // 送る時に使うFile
  const [pdfFileName, setPdfFileName] = useState("");
  const [pdfSharing, setPdfSharing] = useState(false);

  const handleGeneratePdf = async () => {
    setPdfGenerating(true);
    setPdfError("");
    try {
      const doc = await generateInvoicePdf({
        year, month, editableRows, issuer, invoiceNumber, clientName, issueDate, bankInfo, note, summary, periodText, pdfLayout,
      });
      const safe = (t) => String(t || "").replace(/[\\/:*?"<>|#&'%]/g, "").replace(/\s+/g, " ").trim();
      const fileName = `請求書_${safe(clientName) || "まとめ"}_${year}年${month}月分.pdf`;
      const blob = doc.output("blob");
      const url = URL.createObjectURL(blob);
      setPdfFile(new File([blob], fileName, { type: "application/pdf" }));
      setPdfFileName(fileName);
      setPdfPreviewUrl(url); // ここで確認画面を開く(まだ送らない)
    } catch (e) {
      console.error(e);
      setPdfError("PDFの作成に失敗しました。もう一度お試しください。");
    } finally {
      setPdfGenerating(false);
    }
  };

  const closePdfPreview = () => {
    if (pdfPreviewUrl) URL.revokeObjectURL(pdfPreviewUrl);
    setPdfPreviewUrl(null);
    setPdfFile(null);
  };

  const handleSharePdf = async () => {
    if (!pdfFile) return;
    setPdfSharing(true);
    try {
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        try {
          await navigator.share({ files: [pdfFile], title: pdfFileName });
        } catch (shareErr) {
          if (!(shareErr && shareErr.name === "AbortError")) throw shareErr;
        }
      } else {
        // 共有に対応してない場合はダウンロードする
        const a = document.createElement("a");
        a.href = pdfPreviewUrl;
        a.download = pdfFileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    } catch (e) {
      console.error(e);
      setPdfError("送信に失敗しました。もう一度お試しください。");
    } finally {
      setPdfSharing(false);
    }
  };

  return (
    <div style={{ minHeight: "100vh", background: "#3A3D45", overflowX: "auto" }}>
      {/* 操作バー(印刷時は隠す) */}
      <div className="no-print" style={{ position: "sticky", top: 0, background: "var(--bg)", padding: "14px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", zIndex: 10 }}>
        <button onClick={onBack} style={{ background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", gap: 6, color: "var(--accentText)", fontSize: 13, fontWeight: 700 }}>
          <ChevronLeft size={20} /> 戻って修正する
        </button>
        <button
          data-tour="pdf-create"
          onClick={handleGeneratePdf}
          disabled={pdfGenerating}
          style={{ background: pdfGenerating ? "#8A7248" : "#F5A623", border: "none", borderRadius: 10, padding: "9px 16px", color: "#1C1F26", fontSize: 13, fontWeight: 800, cursor: pdfGenerating ? "default" : "pointer", display: "flex", alignItems: "center", gap: 6 }}
        >
          {pdfGenerating && <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} />}
          {pdfGenerating ? "作成中…" : "PDFを作成する"}
        </button>
      </div>
      {pdfError && (
        <p className="no-print" style={{ color: "#FF9B9B", fontSize: 12, textAlign: "center", padding: "8px 16px 0" }}>{pdfError}</p>
      )}
      <p className="no-print" style={{ color: "var(--text2)", fontSize: 11, textAlign: "center", padding: "8px 16px 0", lineHeight: 1.6 }}>
        下の白い紙面が実際の印刷イメージです。文字はタップして直接修正できます。<br />明細の表は横にスクロールして見られます。
      </p>
      {summary.taxTotal > 0 && !invoiceNumber.trim() && (
        <p className="no-print" style={{ color: "var(--warn)", fontSize: 11, textAlign: "center", padding: "6px 16px 0", lineHeight: 1.6 }}>
          ※ 登録番号が空です。インボイス（適格請求書）として出す場合は、T＋13桁の登録番号を入れてください。
        </p>
      )}

      {/* 印刷イメージ(紙面) */}
      <div className="pdf-paper" style={{ background: "#fff", color: "#000", maxWidth: 780, margin: "16px auto", padding: "28px 32px", fontFamily: "'Hiragino Sans','Zen Kaku Gothic New',sans-serif", boxShadow: "0 4px 20px rgba(0,0,0,0.3)" }}>
        <div style={{ textAlign: "center", fontSize: 20, fontWeight: 800, letterSpacing: 6, marginBottom: 20 }}>請求書</div>

        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 20, fontSize: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ marginBottom: 4 }}>
              <input value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="請求先（会社名）" style={{ ...printFieldStyle, fontSize: 14, fontWeight: 700 }} />
            </div>
            <div style={{ color: "#555" }}>御中</div>
          </div>
          <div style={{ width: 150, textAlign: "right" }}>
            <input value={issueDate} onChange={(e) => setIssueDate(e.target.value)} style={{ ...printFieldStyle, textAlign: "right" }} />
            <div style={{ marginTop: 10 }}>
              <input value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="発行者名（自分の名前）" style={{ ...printFieldStyle, textAlign: "right" }} />
            </div>
            <div style={{ marginTop: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 4, justifyContent: "flex-end" }}>
                <span style={{ fontSize: 10, color: "#555", whiteSpace: "nowrap" }}>登録番号</span>
                <input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} placeholder="T0000000000000" style={{ ...printFieldStyle, textAlign: "right", fontSize: 10, color: "#555" }} />
              </div>
            </div>
          </div>
        </div>

        <div style={{ background: "#F5F5F5", border: "1px solid #ddd", borderRadius: 6, padding: "10px 14px", marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 12, fontWeight: 700 }}>{periodText} ご請求額（税込）</span>
          <span style={{ fontSize: 18, fontWeight: 800 }}>{yen(displayTotal)}</span>
        </div>

        <div
          className={pdfLayout === "landscape" ? "pdf-page-break-after" : ""}
          style={pdfLayout === "landscape" ? { minHeight: "186mm", boxSizing: "border-box" } : undefined}
        >
          <div style={{ border: "1px solid #ddd", borderRadius: 6, padding: "10px 14px", marginBottom: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#555", marginBottom: 6 }}>内訳</div>
            {invoiceSummaryLines(editableRows, summary).map(([label, sum, strong], i, arr) => (
              <div key={label} style={{ display: "flex", justifyContent: "space-between", padding: "5px 0", fontSize: 11, fontWeight: strong ? 800 : 400, borderBottom: i < arr.length - 1 ? "1px solid #eee" : "none", borderTop: strong ? "1px solid #999" : "none" }}>
                <span style={{ color: "#333" }}>{label}</span>
                <span style={{ fontWeight: 700 }}>{yen(sum)}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="pdf-table-scroll" style={{ overflowX: "auto", marginBottom: 16 }}>
        {pdfLayout === "landscape" ? (
          <PdfTableLandscape editableRows={editableRows} updateRow={updateRow} printFieldStyle={printFieldStyle} summary={summary} />
        ) : (
        <table style={{ width: "100%", minWidth: 700, tableLayout: "fixed", borderCollapse: "collapse", fontSize: 9 }}>
          <colgroup>
            <col style={{ width: "7%" }} />
            <col style={{ width: "6%" }} />
            <col style={{ width: "14%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "11%" }} />
            <col style={{ width: "11%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "10%" }} />
          </colgroup>
          <thead>
            <tr style={{ background: "#EDEDED" }}>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "left" }}>日にち</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "left" }}>名前</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "left" }}>現場名</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "left" }}>現場の住所</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "right" }}>人工</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "right" }}>残業代</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "right" }}>燃料費</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "right" }}>高速代</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "right" }}>諸経費</th>
              <th style={{ border: "1px solid #ccc", padding: "5px 3px", textAlign: "right" }}>金額（税抜）</th>
            </tr>
          </thead>
          <tbody>
            {editableRows.map((r, i) => (
              <tr key={i}>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word", verticalAlign: "top" }}><AutoGrowInput value={r.dateLabel} onChange={(v) => updateRow(i, "dateLabel", v)} style={printFieldStyle} /></td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word", verticalAlign: "top" }}><AutoGrowInput value={r.nameLabel} onChange={(v) => updateRow(i, "nameLabel", v)} style={printFieldStyle} /></td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word", verticalAlign: "top" }}><AutoGrowInput value={r.siteLabel} onChange={(v) => updateRow(i, "siteLabel", v)} style={printFieldStyle} /></td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word", verticalAlign: "top" }}><AutoGrowInput value={r.addressLabel} onChange={(v) => updateRow(i, "addressLabel", v)} style={{ ...printFieldStyle, fontSize: 8.5 }} /></td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word" }}><AutoGrowInput value={String(r.ninku)} onChange={(v) => updateRow(i, "ninku", v)} style={{ ...printFieldStyle, textAlign: "right" }} /></td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word" }}><AutoGrowInput value={String(r.overtime)} onChange={(v) => updateRow(i, "overtime", v)} style={{ ...printFieldStyle, textAlign: "right" }} /></td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word", overflowWrap: "break-word" }}>
                  <AutoGrowInput value={String(r.transport)} onChange={(v) => updateRow(i, "transport", v)} style={{ ...printFieldStyle, textAlign: "right" }} />
                  {r.transports && r.transports.length > 0 && (
                    <div style={{ fontSize: 7, color: "#666", textAlign: "right", padding: "0 3px", lineHeight: 1.3, wordBreak: "break-word" }}>
                      {r.transports.map((t, ti) => (
                        <div key={ti}>{t.memo || "移動"}：{yen(transportItemTotal(t))}</div>
                      ))}
                    </div>
                  )}
                </td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word", overflowWrap: "break-word" }}>
                  <AutoGrowInput value={String(r.highway)} onChange={(v) => updateRow(i, "highway", v)} style={{ ...printFieldStyle, textAlign: "right" }} />
                  {r.highways && r.highways.length > 0 && (
                    <div style={{ fontSize: 7, color: "#666", textAlign: "right", padding: "0 3px", lineHeight: 1.3, wordBreak: "break-word" }}>
                      {r.highways.map((h, hi) => (
                        <div key={hi}>{h.fromIC ? `${h.fromIC}IC〜${h.toIC}IC` : "高速代"}：{yen(highwayItemTotal(h))}</div>
                      ))}
                    </div>
                  )}
                </td>
                <td style={{ border: "1px solid #ccc", padding: 2, wordBreak: "break-word", overflowWrap: "break-word" }}>
                  <AutoGrowInput value={String(r.miscExpense)} onChange={(v) => updateRow(i, "miscExpense", v)} style={{ ...printFieldStyle, textAlign: "right" }} />
                  {r.expenses && r.expenses.length > 0 && (
                    <div style={{ fontSize: 7, color: "#666", textAlign: "right", padding: "0 3px", lineHeight: 1.3, wordBreak: "break-word" }}>
                      {r.expenses.map((e, ei) => (
                        <div key={ei}>{e.label}：{yen(e.amount)}</div>
                      ))}
                    </div>
                  )}
                </td>
                <td style={{ border: "1px solid #ccc", padding: "4px 5px", textAlign: "right", fontWeight: 700, fontSize: 11 }}>{yen(r.total)}{r.taxRate > 0 ? <div style={{ fontSize: 8, color: "#666", fontWeight: 400 }}>{r.taxRate}%対象</div> : null}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={9} style={{ border: "1px solid #ccc", padding: "6px 8px", textAlign: "right", fontWeight: 800, background: "#F5F5F5" }}>明細合計（税抜）</td>
              <td style={{ border: "1px solid #ccc", padding: "6px 8px", textAlign: "right", fontWeight: 800, background: "#F5F5F5" }}>{yen(summary.subtotal)}</td>
            </tr>
          </tfoot>
        </table>
        )}
        </div>

        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 10, color: "#777", marginBottom: 4 }}>振込先</div>
          <textarea value={bankInfo} onChange={(e) => setBankInfo(e.target.value)} placeholder="銀行名・支店名・口座番号など" style={{ ...printFieldStyle, minHeight: 40, resize: "vertical", borderBottom: "1px solid #ccc" }} />
        </div>

        <div>
          <div style={{ fontSize: 10, color: "#777", marginBottom: 4 }}>備考</div>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="お支払期限など" style={{ ...printFieldStyle, minHeight: 50, resize: "vertical", borderBottom: "1px solid #ccc" }} />
        </div>
      </div>

      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 12mm; }
          body * { visibility: hidden; }
          .pdf-paper, .pdf-paper * { visibility: visible; }
          .pdf-paper { position: absolute; top: 0; left: 0; width: 100% !important; max-width: none !important; box-shadow: none !important; margin: 0 !important; box-sizing: border-box; }
          .pdf-paper * { box-sizing: border-box; }
          table { table-layout: fixed !important; width: 100% !important; }
          .pdf-page-break { display: block; page-break-before: always; break-before: page; }
          .pdf-page-break-after { display: block; page-break-after: always; break-after: page; }
          .pdf-chunk td { vertical-align: top !important; }
          .pdf-chunk thead { display: table-header-group; }
          .no-print { display: none !important; }
          .pdf-table-scroll { overflow: visible !important; }
          .pdf-table-scroll table { min-width: 0 !important; }
          input, textarea { border-bottom: none !important; }
        }
      `}</style>

      {pdfPreviewUrl && (
        <div style={{ position: "fixed", inset: 0, background: "var(--bg)", zIndex: 100, display: "flex", flexDirection: "column" }}>
          <div style={{ padding: "12px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "1px solid var(--line)" }}>
            <button onClick={closePdfPreview} style={{ background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", gap: 6, color: "var(--text2)", fontSize: 13, fontWeight: 700 }}>
              <ChevronLeft size={20} /> 戻る
            </button>
            <div style={{ color: "var(--text)", fontSize: 13, fontWeight: 700 }}>作成したPDFを確認</div>
            <div style={{ width: 60 }} />
          </div>
          <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "0 20px", gap: 16 }}>
            <FileText size={48} color="#F5A623" />
            <div style={{ color: "var(--text2)", fontSize: 13, textAlign: "center", lineHeight: 1.6 }}>
              PDFが作成できました。下のボタンで開くと、ページをめくって中身を確認できます。
            </div>
            <button
              onClick={() => window.open(pdfPreviewUrl, "_blank")}
              style={{ background: "var(--card)", border: "1px solid #F5A623", borderRadius: 10, padding: "12px 20px", color: "var(--accentText)", fontWeight: 700, fontSize: 14, cursor: "pointer", display: "flex", alignItems: "center", gap: 8 }}
            >
              <FileText size={16} /> PDFを開いて確認する
            </button>
          </div>
          <div style={{ padding: "12px 16px", borderTop: "1px solid var(--line)", display: "flex", gap: 10 }}>
            <button
              onClick={closePdfPreview}
              style={{ flex: 1, background: "var(--card)", border: "1px solid var(--line)", borderRadius: 10, padding: "12px", color: "var(--text2)", fontWeight: 700, fontSize: 14, cursor: "pointer" }}
            >
              修正しなおす
            </button>
            <button
              onClick={handleSharePdf}
              disabled={pdfSharing}
              style={{ flex: 2, background: pdfSharing ? "#8A7248" : "#F5A623", border: "none", borderRadius: 10, padding: "12px", color: "#1C1F26", fontWeight: 800, fontSize: 14, cursor: pdfSharing ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}
            >
              {pdfSharing && <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} />}
              {pdfSharing ? "処理中…" : "この内容で送る"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// collapsible を付けた枠は、右上の矢印ボタンで中身を隠せる（使わない日の枠を小さくするため）
function Section({ label, children, collapsible = false, tour }) {
  const [open, setOpen] = useState(true);
  const show = !collapsible || open;
  return (
    <div data-tour={tour} style={{ marginTop: 14, background: "var(--card2)", border: "1px solid var(--line)", borderRadius: 14, padding: 14 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: show ? 10 : 0 }}>
        <div style={{ color: "var(--text2)", fontSize: 13, fontWeight: 800 }}>{label}</div>
        {collapsible && (
          <button
            onClick={() => setOpen((v) => !v)}
            aria-label={open ? "この枠を閉じる" : "この枠を開く"}
            style={{ background: "none", border: "none", cursor: "pointer", padding: 4, display: "flex", alignItems: "center" }}
          >
            {open ? <ChevronUp size={18} color="var(--text3)" /> : <ChevronDown size={18} color="#F5A623" />}
          </button>
        )}
      </div>
      {show && children}
    </div>
  );
}
function ChipRow({ children }) { return <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{children}</div>; }
function Chip({ children, active, onClick, isAdd }) {
  return (
    <button onClick={onClick} style={{
      padding: isAdd ? "8px 10px" : "8px 14px", borderRadius: 20,
      border: active ? "1.5px solid #F5A623" : "1px solid var(--line)",
      background: active ? "rgba(245,166,35,0.15)" : "var(--card)",
      color: active ? "var(--accentText)" : "var(--text2)", fontSize: 13, fontWeight: active ? 700 : 500,
      cursor: "pointer", display: "flex", alignItems: "center",
    }}>{children}</button>
  );
}
function ManualInput({ placeholder, value, onChange, numeric }) {
  return (
    <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 6 }}>
      <Pencil size={13} color="var(--text3)" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} inputMode={numeric ? "numeric" : "text"} style={{ ...inputStyle, flex: 1, minWidth: 0 }} />
    </div>
  );
}
function LabeledField({ label, children }) {
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ color: "var(--text3)", fontSize: 11, fontWeight: 700, marginBottom: 5 }}>{label}</div>
      {children}
    </div>
  );
}
function PresetPrompt({ label, onYes }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div style={{ marginTop: 8, display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--card2)", border: "1px dashed var(--line)", borderRadius: 10, padding: "8px 10px" }}>
      <span style={{ color: "var(--text2)", fontSize: 12 }}>{label}</span>
      <div style={{ display: "flex", gap: 6 }}>
        <button onClick={() => { onYes(); setDismissed(true); }} style={{ background: "#F5A623", border: "none", borderRadius: 6, padding: "4px 10px", fontSize: 11, fontWeight: 700, color: "#1C1F26", cursor: "pointer" }}>追加</button>
        <button onClick={() => setDismissed(true)} style={{ background: "transparent", border: "1px solid var(--line)", borderRadius: 6, padding: "4px 10px", fontSize: 11, color: "var(--text3)", cursor: "pointer" }}>いいえ</button>
      </div>
    </div>
  );
}
function AutoGrowInput({ value, onChange, style }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.style.height = "auto";
      ref.current.style.height = ref.current.scrollHeight + "px";
    }
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ ...style, resize: "none", overflow: "hidden", whiteSpace: "pre-wrap", wordBreak: "break-word", display: "block", fontFamily: "inherit" }}
    />
  );
}

function Modal({ children, onClose }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "flex-end", justifyContent: "center", zIndex: 50 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", maxWidth: 480, background: "var(--card)", borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: "20px 18px 28px", position: "relative" }}>
        <button onClick={onClose} style={{ position: "absolute", top: 14, right: 14, background: "none", border: "none", cursor: "pointer" }}><X size={18} color="var(--text3)" /></button>
        {children}
      </div>
    </div>
  );
}

const inputStyle = { background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 8, padding: "9px 10px", color: "var(--text)", fontSize: 16, outline: "none" };
const relTextareaStyle = { ...inputStyle, width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "inherit" };
const moreToggleBtnStyle = { marginTop: 8, background: "none", border: "none", color: "var(--text3)", fontSize: 11, fontWeight: 700, cursor: "pointer", padding: "4px 0", display: "flex", alignItems: "center", gap: 4 };

// プリセットは「新しい順に直近5件」だけ表示し、残りは「他N件を表示」で開閉できるようにする
const PRESET_RECENT_LIMIT = 3;
function RecentPresetChips({ items, renderItem, trailing }) {
  const [expanded, setExpanded] = useState(false);
  const newestFirst = [...items].reverse();
  const hiddenCount = Math.max(0, newestFirst.length - PRESET_RECENT_LIMIT);
  const shown = expanded ? newestFirst : newestFirst.slice(0, PRESET_RECENT_LIMIT);
  return (
    <>
      <ChipRow>
        {shown.map(renderItem)}
        {trailing}
      </ChipRow>
      {hiddenCount > 0 && !expanded && (
        <button onClick={() => setExpanded(true)} style={moreToggleBtnStyle}>
          <ChevronDown size={13} /> 他{hiddenCount}件を表示
        </button>
      )}
      {hiddenCount > 0 && expanded && (
        <button onClick={() => setExpanded(false)} style={moreToggleBtnStyle}>
          直近{PRESET_RECENT_LIMIT}件だけ表示する
        </button>
      )}
    </>
  );
}
const modalBtnStyle = { marginTop: 12, width: "100%", background: "#F5A623", border: "none", borderRadius: 10, padding: "11px", color: "#1C1F26", fontWeight: 800, fontSize: 14, cursor: "pointer" };

const LEGAL_DOCS = {
  guide: {
    tab: "使い方",
    body: [
      ["はじめに", "現場帳は、カレンダーに仕事を入れていくだけで、月末にワンタップで請求書（PDF）が作れるアプリです。"],
      ["仕事を入れる", "カレンダーの日付をタップして、会社・現場・人工などを入力します。よく使う項目はプリセットとして覚えてくれます。"],
      ["請求書を作る", "月末に請求書のボタンを押すと、その月の仕事から会社ごとの請求書が作れます。"],
      ["関係先ノート", "会社や知り合いの電話番号・メモを残せます。タップで電話もできます。"],
      ["データの保管", "データはこの端末に保存され、同時にクラウドにも自動で保存されます。設定の「データを書き出す」で、ファイルとして保管もできます。"],
      ["パスワードを忘れた時", "ログイン画面の「パスワードを忘れた方」から、登録のメールアドレスにリンクを送れます。"],
    ],
  },
  terms: {
    tab: "利用規約",
    body: [
      ["※ご注意", "この文章は発行者が内容を確認して整えるための下書きです。正式な公開前に必ず見直してください。"],
      ["第1条（適用）", "この規約は、【事業者名】（以下「当方」）が提供する「現場帳」（以下「本サービス」）の利用条件を定めるものです。登録した方（以下「利用者」）は、この規約に同意したものとして本サービスを利用します。"],
      ["第2条（登録）", "利用者は、正しいメールアドレスで登録し、パスワードを自分で管理します。第三者に使わせてはいけません。"],
      ["第3条（料金）", "料金・無料期間・支払い方法は、本サービスの申込画面または当方が別に示すものによります。"],
      ["第4条（禁止事項）", "法律に反する利用、他の利用者や当方に迷惑をかける行為、本サービスの運営を妨げる行為、不正アクセスを禁止します。"],
      ["第5条（データ）", "入力したデータの権利は利用者にあります。当方はデータの消失に備えて努力しますが、完全な保管を保証するものではありません。大切なデータは書き出して保管してください。"],
      ["第6条（停止・解約）", "利用者はいつでも解約できます。規約に違反した場合や料金が支払われない場合、当方は利用を止めることがあります。"],
      ["第7条（免責）", "請求書の内容（金額・税・登録番号など）は利用者が確認する責任を負います。本サービスの利用で生じた損害について、当方は故意または重大な過失がある場合を除き責任を負いません。"],
      ["第8条（変更）", "この規約は必要に応じて変更することがあります。変更後に利用を続けた場合、変更に同意したものとします。"],
    ],
  },
  privacy: {
    tab: "プライバシー",
    body: [
      ["※ご注意", "この文章は発行者が内容を確認して整えるための下書きです。正式な公開前に必ず見直してください。"],
      ["集める情報", "メールアドレス、会社名（屋号）、利用者が入力した仕事・請求・関係先などのデータ。"],
      ["使う目的", "ログイン・本人確認、サービスの提供、データの保管、お問い合わせへの対応、料金の請求のために使います。"],
      ["第三者への提供", "法令に基づく場合を除き、本人の同意なく第三者に渡しません。ただし、サービス運営のために次の事業者のサービスを利用します：データベース・認証（Supabase）、配信（Vercel）、メール送信、決済（Stripe）。"],
      ["保管と削除", "データは暗号化された通信でクラウドに保存します。解約後、ご希望があればデータを削除します。"],
      ["お問い合わせ", "【連絡先メールアドレス】"],
    ],
  },
  law: {
    tab: "特商法表記",
    body: [
      ["※ご注意", "有料で販売を始める前に、下の【 】の部分を実際の内容に書き換えてください。"],
      ["販売事業者", "【氏名または事業者名】"],
      ["運営責任者", "【氏名】"],
      ["所在地・電話番号", "【請求があった場合、遅滞なく開示します】（個人事業の場合の取り扱いは、事前に確認してください）"],
      ["連絡先", "【メールアドレス】"],
      ["販売価格", "【月額　円（税込）】"],
      ["支払い方法・時期", "クレジットカード。申込時に登録し、以降は毎月自動で請求されます。"],
      ["サービスの提供時期", "お申し込み後すぐにご利用いただけます。"],
      ["解約・返金", "いつでも解約できます。解約後は次回の請求から停止します。支払い済みの期間の返金は原則行いません。"],
    ],
  },
};

function LegalView({ onBack, startTab }) {
  const [tab, setTab] = useState(startTab || "guide");
  const doc = LEGAL_DOCS[tab];
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "18px 16px 60px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
          <button onClick={onBack} style={iconBtnStyle}><ChevronLeft size={22} color="#F5A623" /></button>
          <div style={{ color: "var(--text)", fontSize: 18, fontWeight: 800 }}>使い方・規約</div>
        </div>
        <ChipRow>
          {Object.entries(LEGAL_DOCS).map(([k, d]) => (
            <Chip key={k} active={tab === k} onClick={() => setTab(k)}>{d.tab}</Chip>
          ))}
        </ChipRow>
        <div style={{ marginTop: 16 }}>
          {doc.body.map(([h, t]) => (
            <div key={h} style={{ marginBottom: 14 }}>
              <div style={{ color: "var(--accentText)", fontSize: 13, fontWeight: 800, marginBottom: 4 }}>{h}</div>
              <div style={{ color: "var(--text2)", fontSize: 13, lineHeight: 1.8 }}>{t}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ------------------- はじめての人向けの案内(実際に画面を操作しながら進む) -------------------
// 画面の中の data-tour="..." の目印を光らせて、その場所を押してもらう。押して次の画面に進んだら自動で次の説明へ
const tourStore = {
  active: false, onFinish: null, listeners: new Set(),
  set(active, onFinish) { this.active = active; this.onFinish = onFinish; this.listeners.forEach((l) => l()); },
  subscribe(l) { this.listeners.add(l); return () => this.listeners.delete(l); },
};
const TOUR_STEPS = [
  { title: "現場帳へようこそ", body: "実際に1件入れて、請求書を作るところまで一緒にやってみよう。光っている所を押すと、次に進むよ。", next: "はじめる" },
  { target: "today", title: "① 日付をタップ", body: "光っている日付（今日）をタップしてみて。", until: "peek-open" },
  { target: "peek-open", title: "② 「入力する」を押す", body: "その日の仕事を入れる画面に進むよ。", until: "add-job" },
  { target: "add-job", title: "③ 「仕事を追加する」を押す", body: "新しい仕事を入れる画面が開くよ。", until: "job-company" },
  { target: "job-company", title: "④ 取引先を入れる", body: "仕事をくれた会社（請求書の宛先）の名前を入れてね。自分の会社名ではないよ。入れたら「次へ」。", next: "次へ", place: "bottom", noDim: true },
  { target: "job-ninku", title: "⑤ 人工（1日の金額）を選ぶ", body: "その日の1人分の金額をボタンで選ぶか、入力してね。お金が発生しない自社の予定なら0円のままでOK。決めたら「次へ」。", next: "次へ", place: "bottom", noDim: true },
  { target: "job-save", title: "⑥ 保存する", body: "これで1件入力完了。「保存する」を押してね。", untilGone: "job-company", untilPresent: "add-job" },
  { target: "back-day", title: "⑦ カレンダーに戻る", body: "入れた仕事がこの日に並んだよ。左上の「＜」でカレンダーに戻ろう。", until: "month-total" },
  { target: "month-total", title: "⑧ 月末はここをタップ", body: "オレンジの合計をタップすると、会社ごとの請求額と請求書の画面に進むよ。", until: "make-invoice", next: "とばす" },
  { target: "make-invoice", title: "⑨ 請求書を作る", body: "会社を選んでこのボタンを押すと、請求書のプレビューが出るよ。（0円の予定だけの時は請求書は作られないので「とばす」でOK）", until: "pdf-create", next: "とばす" },
  { target: "pdf-create", title: "⑩ PDFを作成", body: "「PDFを作成する」で請求書のPDFが完成。そのままLINEやメールで送れるよ。今は押しても押さなくてもOK。", next: "次へ" },
  { title: "最後に「設定」も見てみてね", body: "カレンダー画面の一番下の「設定」で、請求書に載せる名前・振込先、予定をiPhoneのカレンダーに自動で追加（ロック画面に表示）、画面の色（ライト/ダーク）などが変えられるよ。案内はこれでおしまい！", next: "はじめる" },
];
function TourHost() {
  const [, force] = useState(0);
  const [step, setStep] = useState(0);
  const [rect, setRect] = useState(null);
  const scrolledFor = useRef(-1);
  useEffect(() => tourStore.subscribe(() => { setStep(0); force((n) => n + 1); }), []);
  const active = tourStore.active;
  // 案内中は、指で画面を動かせないようにする(迷子にならないように)。必要な場所へは案内が自動で動かす
  // また、案内のカードで画面の一番下(保存ボタンなど)が隠れないように下に余白を足す
  useEffect(() => {
    if (!active) return undefined;
    const prev = document.body.style.paddingBottom;
    document.body.style.paddingBottom = "260px";
    const block = (e) => { if (!(e.target && e.target.closest && e.target.closest("[data-tour-card]"))) e.preventDefault(); };
    document.addEventListener("touchmove", block, { passive: false });
    document.addEventListener("wheel", block, { passive: false });
    const prevOverscroll = document.documentElement.style.overscrollBehavior;
    document.documentElement.style.overscrollBehavior = "none";
    return () => {
      document.body.style.paddingBottom = prev;
      document.removeEventListener("touchmove", block);
      document.removeEventListener("wheel", block);
      document.documentElement.style.overscrollBehavior = prevOverscroll;
    };
  }, [active]);
  const cur = TOUR_STEPS[step];
  useEffect(() => {
    if (!active || !cur) return undefined;
    const tick = () => {
      const q = (k) => document.querySelector(`[data-tour="${k}"]`);
      // 次に進む条件
      if (cur.until && q(cur.until) && !(cur.target && cur.target === cur.until)) { setStep((n) => n + 1); return; }
      if (cur.untilGone && !q(cur.untilGone) && q(cur.untilPresent)) { setStep((n) => n + 1); return; }
      const el = cur.target ? q(cur.target) : null;
      if (el) {
        if (scrolledFor.current !== step) { scrolledFor.current = step; el.scrollIntoView({ block: "center", behavior: "auto" }); }
      }
    };
    // 光らせる枠の位置は毎フレーム追いかける(カクカクしないように)
    let raf = 0;
    let last = "";
    const follow = () => {
      const el = cur.target ? document.querySelector(`[data-tour="${cur.target}"]`) : null;
      if (el) {
        const r = el.getBoundingClientRect();
        const key = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
        if (key !== last) { last = key; setRect({ x: r.left, y: r.top, w: r.width, h: r.height }); }
      } else if (last !== "none") { last = "none"; setRect(null); }
      raf = requestAnimationFrame(follow);
    };
    tick();
    follow();
    const id = setInterval(tick, 250);
    return () => { clearInterval(id); cancelAnimationFrame(raf); };
  }, [active, step]);
  if (!active || !cur) return null;
  const finish = () => { const f = tourStore.onFinish; tourStore.set(false, null); if (f) f(); };
  const goNext = () => (step >= TOUR_STEPS.length - 1 ? finish() : setStep(step + 1));
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const cardAtTop = cur.place === "bottom" ? false : rect ? rect.y + rect.h / 2 > vh * 0.5 : false;
  const centered = !cur.target;
  const pad = 6;
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 200, pointerEvents: centered ? "auto" : "none" }}>
      <style>{`@keyframes tourPulse { 0%,100% { box-shadow: 0 0 0 9999px rgba(0,0,0,0.5), 0 0 0 0 rgba(245,166,35,0.9); } 50% { box-shadow: 0 0 0 9999px rgba(0,0,0,0.5), 0 0 0 8px rgba(245,166,35,0.25); } }`}</style>
      {centered && <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.6)" }} />}
      {!centered && rect && (
        <div style={{ position: "absolute", left: rect.x - pad, top: rect.y - pad, width: rect.w + pad * 2, height: rect.h + pad * 2, borderRadius: 14, border: "3px solid #F5A623", animation: cur.noDim ? "none" : "tourPulse 1.4s ease-in-out infinite", pointerEvents: "none" }} />
      )}
      <div
        data-tour-card="1"
        style={{
          position: "absolute", left: 12, right: 12, pointerEvents: "auto",
          ...(centered ? { top: "50%", transform: "translateY(-50%)" } : cardAtTop ? { top: "calc(env(safe-area-inset-top, 0px) + 12px)" } : { bottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)" }),
          maxWidth: 440, margin: "0 auto", background: "var(--card)", border: "1.5px solid #F5A623", borderRadius: 16, padding: "14px 16px", boxShadow: "0 8px 30px rgba(0,0,0,0.35)",
        }}
      >
        <div style={{ display: "flex", gap: 4, marginBottom: 10 }}>
          {TOUR_STEPS.map((_, k) => <div key={k} style={{ flex: 1, height: 3, borderRadius: 2, background: k <= step ? "#F5A623" : "var(--line)" }} />)}
        </div>
        <div style={{ color: "var(--text)", fontSize: 16, fontWeight: 800, marginBottom: 6 }}>{cur.title}</div>
        <div style={{ color: "var(--text2)", fontSize: 13, lineHeight: 1.7 }}>{cur.body}</div>
        {!centered && !rect && <div style={{ color: "var(--warn)", fontSize: 12, marginTop: 6 }}>※ 光らせる場所が見つからない時は、前の画面に戻ってみてね。</div>}
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button onClick={finish} style={{ flex: 1, background: "none", border: "1px solid var(--line)", borderRadius: 10, padding: "10px", color: "var(--text3)", fontWeight: 700, fontSize: 13, cursor: "pointer" }}>
            {step >= TOUR_STEPS.length - 1 ? "閉じる" : "案内をやめる"}
          </button>
          {cur.next && (
            <button onClick={goNext} style={{ flex: 2, background: "#F5A623", border: "none", borderRadius: 10, padding: "10px", color: "#1C1F26", fontWeight: 800, fontSize: 14, cursor: "pointer" }}>{cur.next}</button>
          )}
        </div>
        <div style={{ color: "var(--text4)", fontSize: 11, textAlign: "center", marginTop: 8 }}>案内中は画面が動かないようになっています。この案内は、設定画面からいつでも見直せます</div>
      </div>
    </div>
  );
}

function SyncConflictScreen({ onChoose, localInfo, remoteInfo }) {
  const desc = (i) => (i && i.days > 0 ? `仕事が入っている日：${i.days}日（最後は${dateLabelOf(i.last)}）` : "仕事の入力なし");
  const btn = { width: "100%", borderRadius: 12, padding: "14px 12px", fontSize: 14, fontWeight: 800, cursor: "pointer", marginBottom: 10, border: "1px solid var(--line)", background: "var(--card)", color: "var(--text)" };
  return (
    <FullScreenCenter>
      <div style={{ color: "var(--text)", fontSize: 17, fontWeight: 800, marginBottom: 10, textAlign: "center" }}>データが2か所にあります</div>
      <div style={{ color: "var(--text3)", fontSize: 13, lineHeight: 1.7, marginBottom: 18, textAlign: "center" }}>
        この端末のデータと、クラウドに保存されているデータが違っています。どちらを使いますか？選ばなかった方は上書きされます。
      </div>
      <button style={btn} onClick={() => onChoose(false)}>この端末のデータを使う<div style={{ color: "var(--warn)", fontSize: 12, fontWeight: 700, marginTop: 6 }}>{desc(localInfo)}</div><div style={{ color: "var(--text3)", fontSize: 11, fontWeight: 500, marginTop: 4 }}>クラウドの内容を、この端末の内容で置き換えます</div></button>
      <button style={btn} onClick={() => onChoose(true)}>クラウドのデータを使う<div style={{ color: "var(--warn)", fontSize: 12, fontWeight: 700, marginTop: 6 }}>{desc(remoteInfo)}</div>{remoteInfo && remoteInfo.time && <div style={{ color: "var(--text2)", fontSize: 11, marginTop: 2 }}>最後にクラウドに保存：{remoteInfo.time}</div>}<div style={{ color: "var(--text3)", fontSize: 11, fontWeight: 500, marginTop: 4 }}>この端末の内容を、クラウドの内容で置き換えます</div></button>
      <div style={{ color: "var(--text4)", fontSize: 11, lineHeight: 1.6, textAlign: "center", marginTop: 6 }}>迷ったら、仕事が多く入っている方を選んでください。</div>
    </FullScreenCenter>
  );
}

// 目のボタンで見える/隠すを切り替えられるパスワード欄
function PasswordInput({ value, onChange, placeholder, autoComplete }) {
  const [show, setShow] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <input
        type={show ? "text" : "password"} autoComplete={autoComplete} placeholder={placeholder} value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{ ...inputStyle, width: "100%", boxSizing: "border-box", padding: "12px 46px 12px 14px" }}
      />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "パスワードを隠す" : "パスワードを表示する"}
        style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", padding: 10, cursor: "pointer", display: "flex" }}
      >
        {show ? <EyeOff size={18} color="var(--text3)" /> : <Eye size={18} color="var(--text3)" />}
      </button>
    </div>
  );
}

function FullScreenCenter({ children }) {
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)", display: "flex", alignItems: "center", justifyContent: "center", padding: "24px 16px", fontFamily: "'Zen Kaku Gothic New','Hiragino Sans',sans-serif" }}>
      <div style={{ width: "100%", maxWidth: 360 }}>{children}</div>
    </div>
  );
}

function LoginScreen() {
  const [mode, setMode] = useState("login"); // login | signup
  const [companyName, setCompanyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [signedUp, setSignedUp] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [showLegal, setShowLegal] = useState(false);
  const handleLogin = async (e) => {
    e.preventDefault();
    if (!email || !password) return;
    setLoading(true);
    setError("");
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setLoading(false);
    if (error) {
      setError("メールアドレスかパスワードが間違っています。");
    }
  };

  const handleSignup = async (e) => {
    e.preventDefault();
    if (!companyName || !email || !password) return;
    setLoading(true);
    setError("");

    if (password.length < 8) {
      setLoading(false);
      setError("パスワードは8文字以上にしてください。");
      return;
    }
    const { data, error: signUpError } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: { data: { company_name: companyName.trim() }, emailRedirectTo: window.location.origin },
    });
    setLoading(false);
    if (signUpError) {
      setError(signUpError.message.toLowerCase().includes("already") ? "このメールアドレスはすでに登録されています。ログインしてください。" : "登録できませんでした：" + signUpError.message);
      return;
    }
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      setError("このメールアドレスはすでに登録されています。ログインしてください。");
      return;
    }
    // 会社の登録情報は、メール確認後の最初のログイン時に自動で作られる
    setSignedUp(true);
  };

  const handleForgot = async (e) => {
    e.preventDefault();
    if (!email) return;
    setLoading(true);
    setError("");
    const { error: rErr } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
    setLoading(false);
    if (rErr) { setError("送信できませんでした：" + rErr.message); return; }
    setResetSent(true);
  };

  if (signedUp) {
    return (
      <FullScreenCenter>
        <div style={{ textAlign: "center" }}>
          <div style={{ color: "var(--text)", fontSize: 17, fontWeight: 800, marginBottom: 10 }}>確認メールを送りました</div>
          <div style={{ color: "var(--text3)", fontSize: 13, lineHeight: 1.7 }}>
            {email} に届いたメールのリンクを開いて、登録を完了してください。そのあとログインすると、発行元の確認待ちになります。確認が済み次第ご利用いただけます。
            <br />メールが届かない時は、迷惑メールフォルダも見てみてください。
          </div>
        </div>
      </FullScreenCenter>
    );
  }

  if (showLegal) return <LegalView onBack={() => setShowLegal(false)} startTab="terms" />;

  if (resetSent) {
    return (
      <FullScreenCenter>
        <div style={{ textAlign: "center" }}>
          <div style={{ color: "var(--text)", fontSize: 17, fontWeight: 800, marginBottom: 10 }}>メールを送りました</div>
          <div style={{ color: "var(--text3)", fontSize: 13, lineHeight: 1.7, marginBottom: 20 }}>
            {email} に届いたメールのリンクから、新しいパスワードを設定してください。
          </div>
          <button onClick={() => { setResetSent(false); setMode("login"); }} style={{ background: "var(--card2)", border: "none", borderRadius: 10, padding: "12px 24px", color: "var(--text)", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>ログイン画面に戻る</button>
        </div>
      </FullScreenCenter>
    );
  }

  return (
    <FullScreenCenter>
      <h1 style={{ color: "var(--accentText)", fontSize: 24, fontWeight: 800, margin: "0 0 24px", textAlign: "center" }}>現場帳</h1>
      {mode === "forgot" ? (
        <form onSubmit={handleForgot} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ color: "var(--text3)", fontSize: 12, lineHeight: 1.6 }}>登録したメールアドレスに、パスワードを設定し直すリンクを送ります。</div>
          <input
            type="email" autoComplete="username" placeholder="メールアドレス" value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ ...inputStyle, width: "100%", boxSizing: "border-box", padding: "12px 14px" }}
          />
          {error && <div style={{ color: "var(--red)", fontSize: 12 }}>{error}</div>}
          <button
            type="submit" disabled={loading}
            style={{ marginTop: 6, width: "100%", background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 10, padding: "13px 0", color: "#1C1F26", fontWeight: 800, fontSize: 15, cursor: loading ? "default" : "pointer", opacity: loading ? 0.7 : 1 }}
          >
            {loading ? "送信中…" : "メールを送る"}
          </button>
        </form>
      ) : mode === "login" ? (
        <form onSubmit={handleLogin} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <input
            type="email" autoComplete="username" placeholder="メールアドレス" value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ ...inputStyle, width: "100%", boxSizing: "border-box", padding: "12px 14px" }}
          />
          <PasswordInput autoComplete="current-password" placeholder="パスワード" value={password} onChange={setPassword} />
          {error && <div style={{ color: "var(--red)", fontSize: 12 }}>{error}</div>}
          <button
            type="submit" disabled={loading}
            style={{ marginTop: 6, width: "100%", background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 10, padding: "13px 0", color: "#1C1F26", fontWeight: 800, fontSize: 15, cursor: loading ? "default" : "pointer", opacity: loading ? 0.7 : 1 }}
          >
            {loading ? "ログイン中…" : "ログイン"}
          </button>
        </form>
      ) : (
        <form onSubmit={handleSignup} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <input
            type="text" placeholder="会社名・屋号" value={companyName}
            onChange={(e) => setCompanyName(e.target.value)}
            style={{ ...inputStyle, width: "100%", boxSizing: "border-box", padding: "12px 14px" }}
          />
          <input
            type="email" autoComplete="username" placeholder="メールアドレス" value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ ...inputStyle, width: "100%", boxSizing: "border-box", padding: "12px 14px" }}
          />
          <PasswordInput autoComplete="new-password" placeholder="パスワード（8文字以上）" value={password} onChange={setPassword} />
          {error && <div style={{ color: "var(--red)", fontSize: 12 }}>{error}</div>}
          <button
            type="submit" disabled={loading}
            style={{ marginTop: 6, width: "100%", background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 10, padding: "13px 0", color: "#1C1F26", fontWeight: 800, fontSize: 15, cursor: loading ? "default" : "pointer", opacity: loading ? 0.7 : 1 }}
          >
            {loading ? "登録中…" : "新規登録する"}
          </button>
        </form>
      )}
      {mode === "login" && (
        <button
          onClick={() => { setMode("forgot"); setError(""); }}
          style={{ background: "none", border: "none", color: "var(--text3)", fontSize: 12, marginTop: 16, textAlign: "center", width: "100%", cursor: "pointer", textDecoration: "underline" }}
        >
          パスワードを忘れた方
        </button>
      )}
      <button
        onClick={() => { setMode((m) => (m === "login" ? "signup" : "login")); setError(""); }}
        style={{ background: "none", border: "none", color: "var(--text3)", fontSize: 12, marginTop: 14, textAlign: "center", width: "100%", cursor: "pointer", textDecoration: "underline" }}
      >
        {mode === "login" ? "はじめての方はこちら（新規登録）" : "ログインはこちら"}
      </button>
      {mode === "signup" && (
        <div style={{ color: "var(--text4)", fontSize: 11, textAlign: "center", marginTop: 12, lineHeight: 1.6 }}>
          登録すると<button onClick={() => setShowLegal(true)} style={{ background: "none", border: "none", color: "var(--accentText)", fontSize: 11, cursor: "pointer", textDecoration: "underline", padding: 0 }}>利用規約・プライバシー</button>に同意したものとします。
        </div>
      )}
    </FullScreenCenter>
  );
}

function RecoveryScreen({ onDone }) {
  const [pw, setPw] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    if (pw.length < 8) { setError("パスワードは8文字以上にしてください。"); return; }
    setLoading(true);
    setError("");
    const { error: uErr } = await supabase.auth.updateUser({ password: pw });
    setLoading(false);
    if (uErr) { setError("変更できませんでした：" + uErr.message); return; }
    onDone();
  };
  return (
    <FullScreenCenter>
      <h1 style={{ color: "var(--accentText)", fontSize: 22, fontWeight: 800, margin: "0 0 8px", textAlign: "center" }}>新しいパスワード</h1>
      <div style={{ color: "var(--text3)", fontSize: 12, textAlign: "center", marginBottom: 18 }}>8文字以上で設定してください。</div>
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <PasswordInput autoComplete="new-password" placeholder="新しいパスワード" value={pw} onChange={setPw} />
        {error && <div style={{ color: "var(--red)", fontSize: 12 }}>{error}</div>}
        <button type="submit" disabled={loading} style={{ width: "100%", background: "linear-gradient(135deg,#F5A623,#E8871E)", border: "none", borderRadius: 10, padding: "13px 0", color: "#1C1F26", fontWeight: 800, fontSize: 15, cursor: "pointer", opacity: loading ? 0.7 : 1 }}>
          {loading ? "変更中…" : "パスワードを変更する"}
        </button>
      </form>
    </FullScreenCenter>
  );
}

function SuspendedScreen({ onLogout }) {
  return (
    <FullScreenCenter>
      <div style={{ textAlign: "center" }}>
        <div style={{ color: "var(--text)", fontSize: 17, fontWeight: 800, marginBottom: 10 }}>ご利用いただけません</div>
        <div style={{ color: "var(--text3)", fontSize: 13, lineHeight: 1.7, marginBottom: 24 }}>
          現在このアカウントはご利用いただけません。登録直後の方は発行元の確認をお待ちください。それ以外で心当たりがない場合は、発行元にお問い合わせください。
        </div>
        <button
          onClick={onLogout}
          style={{ background: "var(--card2)", border: "none", borderRadius: 10, padding: "12px 24px", color: "var(--text)", fontSize: 14, fontWeight: 700, cursor: "pointer" }}
        >
          ログアウト
        </button>
      </div>
    </FullScreenCenter>
  );
}

export default function AuthGate() {
  const [authLoading, setAuthLoading] = useState(true);
  const [session, setSession] = useState(null);
  const [accessState, setAccessState] = useState("checking"); // checking | active | inactive | error
  const [adminView, setAdminView] = useState("admin"); // admin | calendar （管理者アカウントだけが使う、画面切り替え用）
  const [recovery, setRecovery] = useState(false); // パスワード再設定のリンクから来た時

  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      setSession(data.session || null);
      setAuthLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((event, newSession) => {
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
      setSession(newSession || null);
    });
    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!session || session.user.id === ADMIN_USER_ID) {
      setAccessState("checking");
      return;
    }
    setAccessState("checking");
    supabase
      .from("companies")
      .select("is_active")
      .eq("user_id", session.user.id)
      .maybeSingle()
      .then(async ({ data, error }) => {
        if (cancelled) return;
        if (!error && !data) {
          // メール確認後の初回ログイン：会社の登録情報をここで作る(承認待ちの状態で)
          const meta = session.user.user_metadata || {};
          await supabase.from("companies").insert({
            user_id: session.user.id,
            company_name: meta.company_name || session.user.email,
            email: session.user.email,
            is_active: false,
          });
          if (cancelled) return;
          setAccessState("inactive");
        } else if (error) {
          // 電波がない時などは、前回確認した結果を使う(圏外の現場でも開けるように)
          let cached = null;
          try { cached = localStorage.getItem(`genbacho-access:${session.user.id}`); } catch (e) { /* 無視 */ }
          setAccessState(cached === "active" ? "active" : "inactive");
        } else {
          setAccessState(data.is_active ? "active" : "inactive");
          try { localStorage.setItem(`genbacho-access:${session.user.id}`, data.is_active ? "active" : "inactive"); } catch (e) { /* 無視 */ }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session]);

  const handleLogout = () => {
    supabase.auth.signOut();
  };

  if (authLoading) {
    return (
      <div style={{ minHeight: "100vh", background: "var(--bg)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Loader2 size={28} color="#F5A623" style={{ animation: "spin 1s linear infinite" }} />
        <style>{`@keyframes spin { from { transform: rotate(0deg);} to { transform: rotate(360deg);} }`}</style>
      </div>
    );
  }

  if (!session) {
    return <LoginScreen />;
  }

  if (recovery) {
    return <RecoveryScreen onDone={() => setRecovery(false)} />;
  }

  if (session.user.id === ADMIN_USER_ID) {
    if (adminView === "calendar") {
      return <><InvoiceApp userId={session.user.id} onLogout={handleLogout} onBackToAdmin={() => setAdminView("admin")} /><TourHost /></>;
    }
    return <AdminPanel onLogout={handleLogout} onOpenCalendar={() => setAdminView("calendar")} />;
  }

  if (accessState === "checking") {
    return (
      <div style={{ minHeight: "100vh", background: "var(--bg)", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Loader2 size={28} color="#F5A623" style={{ animation: "spin 1s linear infinite" }} />
        <style>{`@keyframes spin { from { transform: rotate(0deg);} to { transform: rotate(360deg);} }`}</style>
      </div>
    );
  }

  if (accessState !== "active") {
    return <SuspendedScreen onLogout={handleLogout} />;
  }

  return <><InvoiceApp userId={session.user.id} onLogout={handleLogout} /><TourHost /></>;
}
