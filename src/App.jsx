import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  PlusCircle,
  RotateCcw,
  Tag,
  Package,
  History,
  Bell,
  BellRing,
  Search,
  Download,
  Upload,
  FileSpreadsheet,
  Trash2,
  Pencil,
  AlertTriangle,
  CheckCircle2,
  X,
  ScanBarcode,
  Camera,
  Zap,
  ArrowUpDown,
  Copy,
  CalendarCheck2,
  Cloud,
  CloudOff,
  RefreshCw,
} from "lucide-react";
import { Capacitor } from "@capacitor/core";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { isSupabaseConfigured } from "./lib/supabaseClient";
import {
  fetchCloudState,
  upsertCloudItem,
  upsertCloudItems,
  deleteCloudItem,
  deleteCloudItems,
  insertCloudHistory,
  clearCloudHistory,
  clearAllCloudData,
  subscribeExpiryChanges,
} from "./lib/expirySync";

const STORAGE_KEY = "expiry_tracker_react_v14";
const HISTORY_STORAGE_KEY = "expiry_tracker_purged_history_v14";
const ALERT_SEEN_KEY = "expiry_tracker_alert_seen_v14";
const CATEGORIES = ["식품", "화장품", "디퓨저"];
const DISCOUNT_DAYS_BY_CATEGORY = {
  식품: 60, // 2개월 전
  화장품: 120, // 4개월 전
  디퓨저: 120, // 4개월 전
};
const RETURN_DAYS_BY_CATEGORY = {
  식품: 14, // 2주 전
  화장품: 14, // 2주 전
  디퓨저: 0, // 유통기한 당일
};
const RETURN_RED_HIGHLIGHT_DAYS_BY_CATEGORY = {
  식품: 14, // 2주 전
  화장품: 14, // 2주 전
  디퓨저: 0, // 유통기한 당일
};
const SUPPORTED_BARCODE_FORMATS = [
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
  "code_128",
  "code_39",
  "qr_code",
];

function getCategoryBadgeClass(category) {
  switch (category) {
    case "화장품":
      return "bg-purple-100 text-purple-700";
    case "디퓨저":
      return "bg-teal-100 text-teal-700";
    case "식품":
    default:
      return "bg-slate-100 text-slate-700";
  }
}

function getCategoryGuideText(cat) {
  if (cat === "디퓨저") return "반품 당일 · 할인 120일";
  if (cat === "화장품") return "반품 14일 · 할인 120일";
  return "반품 14일 · 할인 60일";
}

function playScanBeep() {
  try {
    if (typeof window === "undefined") return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    osc.onended = () => {
      ctx.close().catch(() => {});
    };
  } catch {
    // 오디오 정책 제한 시 무시
  }
}

async function copyTextToClipboard(text) {
  const value = String(text ?? "");
  if (!value) return false;

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // 폴백 진행
    }
  }

  try {
    if (typeof document === "undefined") return false;
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateOnly(dateStr) {
  if (!dateStr) return null;
  const match = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const target = new Date(year, month - 1, day);
  if (
    target.getFullYear() !== year ||
    target.getMonth() !== month - 1 ||
    target.getDate() !== day
  ) {
    return null;
  }
  return target;
}

function getDiffDaysFromToday(dateStr) {
  const target = parseDateOnly(dateStr);
  if (!target) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target - today) / (1000 * 60 * 60 * 24));
}

function getExpiryMeta(dateStr, category = "식품") {
  const diffDays = getDiffDaysFromToday(dateStr);
  if (diffDays === null) {
    return {
      diffDays: 999,
      label: "-",
      badgeClass: "bg-slate-100 text-slate-600",
      group: "safe",
      isDiscountStartToday: false,
      isReturnHighlightDay: false,
    };
  }

  const returnThreshold = RETURN_DAYS_BY_CATEGORY[category] ?? 14;
  const discountThreshold = DISCOUNT_DAYS_BY_CATEGORY[category] ?? 60;
  const returnRedDay = RETURN_RED_HIGHLIGHT_DAYS_BY_CATEGORY[category] ?? 14;

  if (diffDays < 0) {
    return {
      diffDays,
      label: `만료 +${Math.abs(diffDays)}일`,
      badgeClass: "bg-rose-100 text-rose-700 ring-1 ring-rose-200",
      group: "expired",
      isDiscountStartToday: false,
      isReturnHighlightDay: false,
    };
  }
  if (diffDays <= returnThreshold) {
    const isReturnHighlightDay = diffDays === returnRedDay;
    return {
      diffDays,
      label: diffDays === 0 ? "반품 · D-Day" : `반품 · D-${diffDays}`,
      badgeClass: isReturnHighlightDay
        ? "bg-rose-200 text-rose-900 ring-1 ring-rose-400"
        : "bg-amber-100 text-amber-800 ring-1 ring-amber-200",
      group: "return",
      isDiscountStartToday: false,
      isReturnHighlightDay,
    };
  }
  if (diffDays <= discountThreshold) {
    const isDiscountStartToday = diffDays === discountThreshold;
    return {
      diffDays,
      label: isDiscountStartToday ? `오늘 할인 · D-${diffDays}` : `할인 · D-${diffDays}`,
      badgeClass: isDiscountStartToday
        ? "bg-yellow-200 text-yellow-900 ring-1 ring-yellow-400"
        : "bg-sky-100 text-sky-700 ring-1 ring-sky-200",
      group: "discount",
      isDiscountStartToday,
      isReturnHighlightDay: false,
    };
  }
  return {
    diffDays,
    label: `여유 · D-${diffDays}`,
    badgeClass: "bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200",
    group: "safe",
    isDiscountStartToday: false,
    isReturnHighlightDay: false,
  };
}

function isPastExpiry(dateStr) {
  const diffDays = getDiffDaysFromToday(dateStr);
  return diffDays !== null && diffDays < 0;
}

function isExactSameProduct(a, b) {
  if (!a || !b) return false;
  return (
    String(a.barcode || "").trim() === String(b.barcode || "").trim() &&
    String(a.code || "").trim() === String(b.code || "").trim() &&
    String(a.name || "").trim() === String(b.name || "").trim() &&
    String(a.category || "식품").trim() === String(b.category || "식품").trim() &&
    String(a.expiry || "").trim() === String(b.expiry || "").trim()
  );
}

function createHistoryEntry(item, deletedAt) {
  return {
    id:
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: item?.name || "",
    code: item?.code || "",
    expiry: item?.expiry || "",
    category: item?.category || "식품",
    barcode: item?.barcode || "",
    deletedAt: deletedAt || getTodayKey(),
  };
}

function purgePastItems(rawItems, deletedAt = getTodayKey()) {
  if (!Array.isArray(rawItems)) {
    return { activeItems: [], purgedEntries: [] };
  }
  const activeItems = [];
  const purgedEntries = [];

  for (const item of rawItems) {
    if (isPastExpiry(item?.expiry)) {
      purgedEntries.push(createHistoryEntry(item, deletedAt));
    } else {
      activeItems.push(item);
    }
  }
  return { activeItems, purgedEntries };
}

function loadInitialState() {
  const todayKey = getTodayKey();
  let savedItems = [];
  let savedHistory = [];

  try {
    const rawItems = localStorage.getItem(STORAGE_KEY);
    const parsedItems = rawItems ? JSON.parse(rawItems) : [];
    if (Array.isArray(parsedItems)) {
      savedItems = parsedItems;
    }
  } catch {
    savedItems = [];
  }

  try {
    const rawHistory = localStorage.getItem(HISTORY_STORAGE_KEY);
    const parsedHistory = rawHistory ? JSON.parse(rawHistory) : [];
    if (Array.isArray(parsedHistory)) {
      savedHistory = parsedHistory;
    }
  } catch {
    savedHistory = [];
  }

  const { activeItems, purgedEntries } = purgePastItems(savedItems, todayKey);

  return {
    items: activeItems,
    purgedHistory: purgedEntries.length > 0 ? [...purgedEntries, ...savedHistory] : savedHistory,
    purgedNoticeCount: purgedEntries.length,
  };
}

function escapeCsvCell(value) {
  let str = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

async function downloadCsvString(csvBody, fileName) {
  const csvContent = "\uFEFF" + csvBody;

  if (Capacitor.isNativePlatform()) {
    const targetPath = `Download/${fileName}`;

    await Filesystem.writeFile({
      path: targetPath,
      data: csvContent,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
      recursive: true,
    });

    const uriResult = await Filesystem.getUri({
      directory: Directory.Documents,
      path: targetPath,
    });

    try {
      await Share.share({
        title: fileName,
        text: `${fileName} 저장 완료`,
        url: uriResult.uri,
      });
    } catch {
      // 공유 시트를 닫아도 파일은 이미 저장됨
    }

    return `Documents/${targetPath}`;
  }

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return fileName;
}

async function downloadListCsv(items, filePrefix) {
  const headers = ["분류", "품명", "코드(8자리)", "바코드", "유통기한", "남은일수", "상태"];
  const rows = items.map((item) => {
    const itemCategory = item.category || "식품";
    const meta = getExpiryMeta(item.expiry, itemCategory);
    const dDayText =
      meta.diffDays === 999
        ? ""
        : meta.diffDays === 0
        ? "D-Day"
        : meta.diffDays > 0
        ? `D-${meta.diffDays}`
        : `D+${Math.abs(meta.diffDays)}`;

    return [
      itemCategory,
      item.name,
      item.code || "",
      item.barcode || "",
      item.expiry,
      dDayText,
      meta.label,
    ]
      .map(escapeCsvCell)
      .join(",");
  });

  const body = [headers.map(escapeCsvCell).join(","), ...rows].join("\r\n");
  return await downloadCsvString(body, `${filePrefix}_${getTodayKey()}.csv`);
}

async function downloadPurgedHistoryCsv(historyList) {
  const headers = ["품명", "코드(8자리)", "유통기한", "삭제일", "분류", "바코드"];
  const rows = historyList.map((entry) =>
    [
      entry.name,
      entry.code || "",
      entry.expiry,
      entry.deletedAt,
      entry.category || "식품",
      entry.barcode || "",
    ]
      .map(escapeCsvCell)
      .join(",")
  );

  const body = [headers.map(escapeCsvCell).join(","), ...rows].join("\r\n");
  return await downloadCsvString(body, `자동_삭제_이력_${getTodayKey()}.csv`);
}

async function downloadUploadTemplateCsv() {
  const headers = ["바코드", "코드(8자리)", "품명", "분류", "유통기한"];
  const sampleRows = [
    ["8801234567890", "10000001", "유기농 우유 1L", "식품", "2027-03-20"],
    ["8809876543210", "20000002", "수분 진정 세럼", "화장품", "2027-06-15"],
    ["8805551234567", "30000003", "시트러스 포레스트 디퓨저", "디퓨저", "2027-05-10"],
  ];
  const body = [headers, ...sampleRows]
    .map((row) => row.map(escapeCsvCell).join(","))
    .join("\r\n");
  return await downloadCsvString(body, "제품_일괄등록_양식.csv");
}

function parseCsvRows(text) {
  const cleanText = text.replace(/^\uFEFF/, "");
  const rows = [];
  let currentRow = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (ch === "\r" && next === "\n") {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell !== ""));
}

function normalizeDateString(rawDate) {
  const s = String(rawDate || "").trim().replace(/\./g, "-").replace(/\//g, "-");
  const match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseImportCsv(text) {
  const rows = parseCsvRows(text);
  if (rows.length === 0) {
    return { parsed: [], errors: ["CSV 파일에 데이터가 없습니다."] };
  }

  const headerMap = {
    바코드: "barcode",
    barcode: "barcode",
    코드: "code",
    "코드(8자리)": "code",
    "코드(8자리 숫자)": "code",
    code: "code",
    품명: "name",
    제품명: "name",
    name: "name",
    분류: "category",
    구분: "category",
    category: "category",
    유통기한: "expiry",
    만료일: "expiry",
    expiry: "expiry",
  };

  const firstLower = rows[0].map((c) => c.toLowerCase().replace(/\s+/g, ""));
  const hasHeader = firstLower.some((c) => Object.prototype.hasOwnProperty.call(headerMap, c));

  let colIndex = {
    barcode: 0,
    code: 1,
    name: 2,
    category: 3,
    expiry: 4,
  };
  let startRow = 0;

  if (hasHeader) {
    colIndex = {
      barcode: -1,
      code: -1,
      name: -1,
      category: -1,
      expiry: -1,
    };
    rows[0].forEach((cell, idx) => {
      const key = headerMap[cell.toLowerCase().replace(/\s+/g, "")];
      if (key && colIndex[key] === -1) {
        colIndex[key] = idx;
      }
    });
    startRow = 1;
  }

  const parsed = [];
  const errors = [];

  for (let i = startRow; i < rows.length; i++) {
    const row = rows[i];
    const lineNum = i + 1;

    const rawBarcode = colIndex.barcode >= 0 ? row[colIndex.barcode] || "" : "";
    const rawCode = colIndex.code >= 0 ? row[colIndex.code] || "" : "";
    const rawName = colIndex.name >= 0 ? row[colIndex.name] || "" : "";
    const rawCategory = colIndex.category >= 0 ? row[colIndex.category] || "" : "";
    const rawExpiry = colIndex.expiry >= 0 ? row[colIndex.expiry] || "" : "";

    const cleanName = rawName.trim();
    if (!cleanName) {
      errors.push(`${lineNum}행: 품명이 누락되어 건너뛰었습니다.`);
      continue;
    }

    const normalizedExpiry = normalizeDateString(rawExpiry);
    if (!normalizedExpiry) {
      errors.push(`${lineNum}행 (${cleanName}): 유통기한 형식이 올바르지 않습니다 (YYYY-MM-DD).`);
      continue;
    }

    const digitsCode = rawCode.replace(/\D/g, "");
    if (rawCode.trim() && !/^\d{8}$/.test(digitsCode)) {
      errors.push(`${lineNum}행 (${cleanName}): 코드는 8자리 숫자여야 합니다.`);
      continue;
    }

    const trimmedCat = rawCategory.trim();
    let normalizedCategory = "식품";
    if (!trimmedCat || trimmedCat === "식품") {
      normalizedCategory = "식품";
    } else if (CATEGORIES.includes(trimmedCat)) {
      normalizedCategory = trimmedCat;
    } else {
      errors.push(
        `${lineNum}행 (${cleanName}): 분류는 '식품', '화장품', '디퓨저'만 가능합니다.`
      );
      continue;
    }

    parsed.push({
      id:
        typeof crypto !== "undefined" && crypto.randomUUID
          ? `${crypto.randomUUID()}_${i}`
          : `${Date.now()}_${i}`,
      barcode: rawBarcode.trim(),
      code: digitsCode,
      name: cleanName,
      category: normalizedCategory,
      expiry: normalizedExpiry,
    });
  }

  return { parsed, errors };
}

function getDuplicateKey(item) {
  if (!item.code || !item.expiry) return null;
  return `${item.code}__${item.expiry}`;
}

function applyImportStrategy(existingItems, parsedItems, strategy = "skip") {
  let nextItems = [...existingItems];
  const removedIds = [];
  let addedCount = 0;
  let overwrittenCount = 0;
  let skippedDuplicateCount = 0;
  let autoDeletedExactCount = 0;

  for (const incoming of parsedItems) {
    const matchedExactItems = nextItems.filter((it) => isExactSameProduct(it, incoming));
    if (matchedExactItems.length > 0) {
      matchedExactItems.forEach((it) => removedIds.push(it.id));
      nextItems = nextItems.filter((it) => !isExactSameProduct(it, incoming));
      autoDeletedExactCount += 1;
      continue;
    }

    const key = getDuplicateKey(incoming);
    if (!key) {
      nextItems.push(incoming);
      addedCount += 1;
      continue;
    }

    const existingIdx = nextItems.findIndex((it) => getDuplicateKey(it) === key);
    if (existingIdx === -1) {
      nextItems.push(incoming);
      addedCount += 1;
      continue;
    }

    if (strategy === "overwrite") {
      const prevId = nextItems[existingIdx].id;
      nextItems[existingIdx] = { ...incoming, id: prevId };
      overwrittenCount += 1;
    } else {
      skippedDuplicateCount += 1;
    }
  }

  return {
    nextItems,
    removedIds,
    addedCount,
    overwrittenCount,
    skippedDuplicateCount,
    autoDeletedExactCount,
  };
}

function sortItemsByOption(list, sortBy = "expiry_asc") {
  const copy = [...list];
  switch (sortBy) {
    case "expiry_desc":
      return copy.sort((a, b) => b.expiry.localeCompare(a.expiry));
    case "name_asc":
      return copy.sort((a, b) =>
        a.name.localeCompare(b.name, "ko") || a.expiry.localeCompare(b.expiry)
      );
    case "code_asc":
      return copy.sort((a, b) => {
        const codeA = a.code || "99999999";
        const codeB = b.code || "99999999";
        return codeA.localeCompare(codeB) || a.expiry.localeCompare(b.expiry);
      });
    case "expiry_asc":
    default:
      return copy.sort((a, b) => a.expiry.localeCompare(b.expiry));
  }
}

function ProductCard({
  item,
  onEdit,
  onDelete,
  onCopyBarcode,
  copyBarcodeOnCardClick = false,
  highlightDiscountStartToday = false,
  highlightReturnDDay = false,
}) {
  const itemCategory = item.category || "식품";
  const meta = getExpiryMeta(item.expiry, itemCategory);
  const isTodayDiscountStart = highlightDiscountStartToday && meta.isDiscountStartToday;
  const isReturnRedCard = highlightReturnDDay && meta.isReturnHighlightDay;

  function handleCardClick() {
    if (copyBarcodeOnCardClick && onCopyBarcode) {
      onCopyBarcode(item);
    }
  }

  function handleCardKeyDown(e) {
    if (!copyBarcodeOnCardClick || !onCopyBarcode) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onCopyBarcode(item);
    }
  }

  const cardSurfaceClass = isReturnRedCard
    ? "border-rose-300 bg-rose-50/95 ring-1 ring-rose-300 hover:border-rose-400"
    : isTodayDiscountStart
    ? "border-yellow-300 bg-yellow-50/90 ring-1 ring-yellow-200 hover:border-yellow-400"
    : copyBarcodeOnCardClick
    ? "border-slate-200/90 bg-white hover:border-blue-300 hover:bg-blue-50/20"
    : "border-slate-200/90 bg-white hover:border-slate-300";

  return (
    <li
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
      tabIndex={copyBarcodeOnCardClick ? 0 : undefined}
      role={copyBarcodeOnCardClick ? "button" : undefined}
      title={
        copyBarcodeOnCardClick
          ? item.barcode
            ? `클릭하여 바코드(${item.barcode}) 복사`
            : "등록된 바코드가 없습니다"
          : undefined
      }
      className={`flex flex-col justify-between gap-3 rounded-2xl border px-4 py-3.5 shadow-2xs transition sm:flex-row sm:items-center ${
        copyBarcodeOnCardClick ? "cursor-pointer select-none" : ""
      } ${cardSurfaceClass}`}
    >
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold ${getCategoryBadgeClass(
              itemCategory
            )}`}
          >
            {itemCategory}
          </span>
          {isReturnRedCard && (
            <span className="shrink-0 rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-extrabold text-white">
              {itemCategory === "디퓨저" ? "반품 D-Day" : "반품 임박 · 2주 전"}
            </span>
          )}
          {isTodayDiscountStart && (
            <span className="shrink-0 rounded-md bg-yellow-300/80 px-2 py-0.5 text-[11px] font-extrabold text-yellow-950">
              {itemCategory === "식품" ? "할인 시작 · 2개월 전" : "할인 시작 · 4개월 전"}
            </span>
          )}
          <span className="truncate text-sm font-bold text-slate-900">{item.name}</span>
          {item.code && (
            <span
              className={`shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-medium ${
                isReturnRedCard
                  ? "bg-rose-100 text-rose-900"
                  : isTodayDiscountStart
                  ? "bg-yellow-100/90 text-yellow-900"
                  : "bg-slate-100 text-slate-700"
              }`}
            >
              코드 {item.code}
            </span>
          )}
        </div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
          <span>
            유통기한: <span className="font-medium text-slate-800">{item.expiry}</span>
          </span>
          {item.barcode ? (
            <span className="inline-flex items-center gap-1 font-mono text-slate-700">
              · 바코드: {item.barcode}
              {copyBarcodeOnCardClick && <Copy className="h-3 w-3 text-blue-600" />}
            </span>
          ) : (
            copyBarcodeOnCardClick && (
              <span className="text-[11px] text-slate-400">· 바코드 미등록</span>
            )
          )}
        </p>
      </div>

      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className={`flex shrink-0 items-center justify-between gap-2 border-t pt-2.5 sm:justify-end sm:border-t-0 sm:pt-0 ${
          isReturnRedCard
            ? "border-rose-200"
            : isTodayDiscountStart
            ? "border-yellow-200/80"
            : "border-slate-100"
        }`}
      >
        <span className={`rounded-full px-3 py-1 text-xs font-bold ${meta.badgeClass}`}>
          {meta.label}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onEdit(item)}
            aria-label={`${item.name} 수정`}
            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 active:scale-[0.98]"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>수정</span>
          </button>
          <button
            type="button"
            onClick={() => onDelete(item.id)}
            aria-label={`${item.name} 삭제`}
            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 active:scale-[0.98]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>삭제</span>
          </button>
        </div>
      </div>
    </li>
  );
}

function FilterAndSearchBar({
  categoryFilter,
  onCategoryChange,
  searchQuery,
  onSearchChange,
  sortBy,
  onSortChange,
  placeholder = "품명, 코드, 바코드 검색...",
  extraRight,
}) {
  return (
    <div className="space-y-2.5 rounded-2xl border border-slate-200/90 bg-white p-3.5 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { key: "all", label: "전체 분류" },
            ...CATEGORIES.map((cat) => ({ key: cat, label: cat })),
          ].map((catTab) => {
            const active = categoryFilter === catTab.key;
            return (
              <button
                key={catTab.key}
                type="button"
                onClick={() => onCategoryChange(catTab.key)}
                className={`min-h-[36px] cursor-pointer rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-slate-900 text-white shadow-2xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200/70"
                }`}
              >
                {catTab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onSortChange && (
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700">
              <ArrowUpDown className="h-3.5 w-3.5 text-slate-500" />
              <span className="sr-only">정렬 기준</span>
              <select
                value={sortBy || "expiry_asc"}
                onChange={(e) => onSortChange(e.target.value)}
                aria-label="목록 정렬"
                className="cursor-pointer bg-transparent py-0.5 text-xs font-semibold text-slate-800 outline-none"
              >
                <option value="expiry_asc">유통기한 임박순</option>
                <option value="expiry_desc">유통기한 여유순</option>
                <option value="name_asc">품명 가나다순</option>
                <option value="code_asc">코드순</option>
              </select>
            </label>
          )}
          {extraRight}
        </div>
      </div>

      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          type="search"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-xl border border-slate-200 bg-slate-50/70 py-2 pr-3 pl-9 text-xs text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/15"
        />
      </div>
    </div>
  );
}

export default function App() {
  const initialData = useMemo(() => loadInitialState(), []);

  const [items, setItems] = useState(initialData.items);
  const [purgedHistory, setPurgedHistory] = useState(initialData.purgedHistory);
  const [purgedNoticeCount, setPurgedNoticeCount] = useState(initialData.purgedNoticeCount);
  const [currentDateKey, setCurrentDateKey] = useState(() => getTodayKey());

  const [syncStatus, setSyncStatus] = useState(() =>
    isSupabaseConfigured ? "idle" : "local_only"
  );
  const [lastSyncedAt, setLastSyncedAt] = useState("");

  const [activeTab, setActiveTab] = useState("register");

  // 단건 입력 폼 상태
  const [barcode, setBarcode] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("식품");
  const [expiry, setExpiry] = useState("");
  const [formError, setFormError] = useState("");
  const [formSuccessToast, setFormSuccessToast] = useState("");
  const [pendingFormDuplicate, setPendingFormDuplicate] = useState(null);

  // 데이터 전체 삭제 2단계 확인 상태
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  // 개별 품목 수정 모달 상태
  const [editingItem, setEditingItem] = useState(null);
  const [editBarcode, setEditBarcode] = useState("");
  const [editCode, setEditCode] = useState("");
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("식품");
  const [editExpiry, setEditExpiry] = useState("");
  const [editError, setEditError] = useState("");

  // 바코드 리더기 & 카메라 스캐너 상태
  const [continuousScanMode, setContinuousScanMode] = useState(true);
  const [isBarcodeFocused, setIsBarcodeFocused] = useState(false);
  const [autoFilledNotice, setAutoFilledNotice] = useState("");
  const [newBarcodeNotice, setNewBarcodeNotice] = useState("");
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [cameraPermissionState, setCameraPermissionState] = useState("prompt");
  const [cameraStatusError, setCameraStatusError] = useState("");
  const [manualCameraBarcode, setManualCameraBarcode] = useState("");

  const barcodeInputRef = useRef(null);
  const codeInputRef = useRef(null);
  const nameInputRef = useRef(null);
  const expiryInputRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanTimerRef = useRef(null);
  const toastTimerRef = useRef(null);
  const globalScanBufferRef = useRef("");
  const globalScanTimerRef = useRef(null);

  const guardRef = useRef({
    editingItem: null,
    pendingFormDuplicate: null,
    pendingImport: null,
  });

  // CSV 일괄 업로드 상태
  const [pendingImport, setPendingImport] = useState(null);
  const [importSummary, setImportSummary] = useState(null);
  const fileInputRef = useRef(null);

  // 목록 필터, 정렬 및 검색 상태
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [onlySafeInAllTab, setOnlySafeInAllTab] = useState(false);
  const [returnSortBy, setReturnSortBy] = useState("expiry_desc");
  const [discountSortBy, setDiscountSortBy] = useState("expiry_desc");
  const [todaySortBy, setTodaySortBy] = useState("expiry_asc");

  // 브라우저 알림 및 배너 상태
  const [notifPermission, setNotifPermission] = useState(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      return Notification.permission;
    }
    return "unsupported";
  });
  const [bannerDismissed, setBannerDismissed] = useState(false);

  useEffect(() => {
    guardRef.current = {
      editingItem,
      pendingFormDuplicate,
      pendingImport,
    };
  }, [editingItem, pendingFormDuplicate, pendingImport]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // 스토리지 예외 무시
    }
  }, [items]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(purgedHistory));
    } catch {
      // 스토리지 예외 무시
    }
  }, [purgedHistory]);

  function formatNowTime() {
    const now = new Date();
    return now.toTimeString().slice(0, 8);
  }

  async function runCloudSyncAction(actionFn) {
    if (!isSupabaseConfigured) return;
    setSyncStatus("syncing");
    try {
      await actionFn();
      setSyncStatus("synced");
      setLastSyncedAt(formatNowTime());
    } catch {
      setSyncStatus("error");
    }
  }

  async function pullFromCloud(allowSeedIfEmpty = false) {
    if (!isSupabaseConfigured) return;
    setSyncStatus("syncing");
    try {
      const remote = await fetchCloudState();
      if (!remote) return;

      const localItems = initialData.items;
      const localHistory = initialData.purgedHistory;

      if (
        allowSeedIfEmpty &&
        remote.items.length === 0 &&
        remote.purgedHistory.length === 0 &&
        localItems.length > 0
      ) {
        await upsertCloudItems(localItems);
        if (localHistory.length > 0) {
          await insertCloudHistory(localHistory);
        }
        setSyncStatus("synced");
        setLastSyncedAt(formatNowTime());
        return;
      }

      const todayKey = getTodayKey();
      const { activeItems, purgedEntries } = purgePastItems(remote.items, todayKey);
      setItems(activeItems);
      setPurgedHistory(
        purgedEntries.length > 0
          ? [...purgedEntries, ...remote.purgedHistory]
          : remote.purgedHistory
      );
      if (purgedEntries.length > 0) {
        setPurgedNoticeCount((c) => c + purgedEntries.length);
        await insertCloudHistory(purgedEntries);
      }
      setSyncStatus("synced");
      setLastSyncedAt(formatNowTime());
    } catch {
      setSyncStatus("error");
    }
  }

  useEffect(() => {
    if (!isSupabaseConfigured) return;

    let cancelled = false;
    let syncTimer = null;

    (async () => {
      if (!cancelled) {
        await pullFromCloud(true);
      }
    })();

    const unsubscribe = subscribeExpiryChanges(() => {
      const {
        editingItem: curEdit,
        pendingFormDuplicate: curDup,
        pendingImport: curImp,
      } = guardRef.current;
      if (curEdit || curDup || curImp) return;

      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        if (!cancelled) {
          pullFromCloud(false);
        }
      }, 250);
    });

    return () => {
      cancelled = true;
      clearTimeout(syncTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      if (globalScanTimerRef.current) {
        clearTimeout(globalScanTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setCameraPermissionState("unsupported");
      return;
    }

    let permissionStatus = null;
    let active = true;

    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions
        .query({ name: "camera" })
        .then((status) => {
          if (!active) return;
          permissionStatus = status;
          setCameraPermissionState(status.state);
          status.onchange = () => {
            if (active) setCameraPermissionState(status.state);
          };
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      if (permissionStatus) {
        permissionStatus.onchange = null;
      }
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      const latestKey = getTodayKey();
      if (latestKey !== currentDateKey) {
        setCurrentDateKey(latestKey);
        setItems((prev) => {
          const { activeItems, purgedEntries } = purgePastItems(prev, latestKey);
          if (purgedEntries.length > 0) {
            setPurgedNoticeCount((c) => c + purgedEntries.length);
            setPurgedHistory((h) => [...purgedEntries, ...h]);
            runCloudSyncAction(() => insertCloudHistory(purgedEntries));
            return activeItems;
          }
          return prev;
        });
      }
    }, 60 * 1000);

    return () => clearInterval(timer);
  }, [currentDateKey]);

  useEffect(() => {
    if (activeTab === "register" && continuousScanMode && !cameraModalOpen && !editingItem) {
      const id = setTimeout(() => {
        barcodeInputRef.current?.focus();
      }, 60);
      return () => clearTimeout(id);
    }
  }, [activeTab, continuousScanMode, cameraModalOpen, editingItem]);

  useEffect(() => {
    if (activeTab !== "register" || cameraModalOpen || editingItem) return;

    function handleGlobalScannerKeyDown(e) {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "Enter") {
        const captured = globalScanBufferRef.current.trim();
        globalScanBufferRef.current = "";
        if (globalScanTimerRef.current) {
          clearTimeout(globalScanTimerRef.current);
          globalScanTimerRef.current = null;
        }
        if (captured.length >= 4) {
          e.preventDefault();
          processScannedBarcode(captured);
        }
        return;
      }

      if (e.key.length === 1) {
        globalScanBufferRef.current += e.key;
        if (globalScanTimerRef.current) {
          clearTimeout(globalScanTimerRef.current);
        }
        globalScanTimerRef.current = setTimeout(() => {
          globalScanBufferRef.current = "";
        }, 120);
      }
    }

    window.addEventListener("keydown", handleGlobalScannerKeyDown);
    return () => {
      window.removeEventListener("keydown", handleGlobalScannerKeyDown);
      if (globalScanTimerRef.current) {
        clearTimeout(globalScanTimerRef.current);
        globalScanTimerRef.current = null;
      }
      globalScanBufferRef.current = "";
    };
  }, [activeTab, cameraModalOpen, editingItem, items, purgedHistory]);

  async function requestCameraAccess(keepOpenInModal = false) {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia
    ) {
      setCameraPermissionState("unsupported");
      setCameraStatusError(
        "현재 브라우저 환경에서는 카메라 접근을 지원하지 않습니다. 아래 입력창에 바코드를 직접 입력하거나 USB/블루투스 리더기를 사용해 주세요."
      );
      return null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      setCameraPermissionState("granted");
      setCameraStatusError("");
      if (!keepOpenInModal) {
        stream.getTracks().forEach((track) => track.stop());
        showQuickToast("바코드 스캔용 카메라 사용 권한이 허용되었습니다.");
        return null;
      }
      return stream;
    } catch (err) {
      const denied =
        err && (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      setCameraPermissionState(denied ? "denied" : "prompt");
      setCameraStatusError(
        denied
          ? "카메라 사용 권한이 거부되었습니다. 브라우저 주소창 옆 권한 설정에서 카메라를 허용하거나 아래에 바코드를 직접 입력해 주세요."
          : "카메라를 실행할 수 없습니다. 기기 연결 상태를 확인하거나 아래에 바코드를 직접 입력해 주세요."
      );
      return null;
    }
  }

  useEffect(() => {
    if (!cameraModalOpen) {
      if (scanTimerRef.current) {
        clearInterval(scanTimerRef.current);
        scanTimerRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      return;
    }

    let cancelled = false;
    setCameraStatusError("");
    setManualCameraBarcode("");

    async function startCameraScanner() {
      const stream = await requestCameraAccess(true);
      if (!stream) return;

      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }

      if (typeof window === "undefined" || !("BarcodeDetector" in window)) {
        setCameraStatusError(
          "이 브라우저는 카메라 자동 바코드 인식(BarcodeDetector)을 지원하지 않습니다. 화면을 보며 아래 입력창에 숫자를 직접 입력해 주세요."
        );
        return;
      }

      let detector;
      try {
        detector = new window.BarcodeDetector({ formats: SUPPORTED_BARCODE_FORMATS });
      } catch {
        detector = new window.BarcodeDetector();
      }

      scanTimerRef.current = setInterval(async () => {
        if (cancelled || !videoRef.current || videoRef.current.readyState < 2) return;
        try {
          const barcodes = await detector.detect(videoRef.current);
          if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
            const detectedCode = String(barcodes[0].rawValue).trim();
            if (detectedCode) {
              playScanBeep();
              setCameraModalOpen(false);
              processScannedBarcode(detectedCode);
            }
          }
        } catch {
          // 프레임 인식 일시 오류 무시
        }
      }, 280);
    }

    startCameraScanner();

    return () => {
      cancelled = true;
      if (scanTimerRef.current) {
        clearInterval(scanTimerRef.current);
        scanTimerRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, [cameraModalOpen]);

  const totalBadgeCounts = useMemo(() => {
    let returnCount = 0;
    let discountCount = 0;
    let todayCount = 0;
    for (const item of items) {
      const meta = getExpiryMeta(item.expiry, item.category || "식품");
      if (meta.group === "return") returnCount += 1;
      else if (meta.group === "discount") discountCount += 1;

      if (meta.isReturnHighlightDay || meta.isDiscountStartToday) {
        todayCount += 1;
      }
    }
    return {
      today: todayCount,
      return: returnCount,
      discount: discountCount,
      all: items.length,
      history: purgedHistory.length,
    };
  }, [items, purgedHistory]);

  const categoryScopedItems = useMemo(() => {
    if (categoryFilter === "all") return items;
    return items.filter((item) => (item.category || "식품") === categoryFilter);
  }, [items, categoryFilter]);

  const groupedLists = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const sorted = [...categoryScopedItems]
      .sort((a, b) => a.expiry.localeCompare(b.expiry))
      .filter((item) => {
        if (!q) return true;
        return (
          item.name.toLowerCase().includes(q) ||
          (item.barcode && item.barcode.toLowerCase().includes(q)) ||
          (item.code && item.code.includes(q))
        );
      });

    const buckets = {
      all: sorted,
      today: [],
      todayReturn: [],
      todayDiscount: [],
      return: [],
      discount: [],
      expired: [],
      safe: [],
    };

    for (const item of sorted) {
      const meta = getExpiryMeta(item.expiry, item.category || "식품");
      buckets[meta.group].push(item);

      if (meta.isReturnHighlightDay) {
        buckets.todayReturn.push(item);
        buckets.today.push(item);
      } else if (meta.isDiscountStartToday) {
        buckets.todayDiscount.push(item);
        buckets.today.push(item);
      }
    }

    buckets.return = sortItemsByOption(buckets.return, returnSortBy);
    buckets.discount = sortItemsByOption(buckets.discount, discountSortBy);
    buckets.today = sortItemsByOption(buckets.today, todaySortBy);
    buckets.todayReturn = sortItemsByOption(buckets.todayReturn, todaySortBy);
    buckets.todayDiscount = sortItemsByOption(buckets.todayDiscount, todaySortBy);

    return buckets;
  }, [categoryScopedItems, searchQuery, returnSortBy, discountSortBy, todaySortBy]);

  const returnHighlightCount = useMemo(() => {
    return groupedLists.return.filter(
      (item) => getExpiryMeta(item.expiry, item.category || "식품").isReturnHighlightDay
    ).length;
  }, [groupedLists.return]);

  const todayDiscountStartCount = useMemo(() => {
    return groupedLists.discount.filter(
      (item) => getExpiryMeta(item.expiry, item.category || "식품").isDiscountStartToday
    ).length;
  }, [groupedLists.discount]);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return purgedHistory.filter((entry) => {
      const matchesCat = categoryFilter === "all" || (entry.category || "식품") === categoryFilter;
      if (!matchesCat) return false;
      if (!q) return true;
      return (
        (entry.name && entry.name.toLowerCase().includes(q)) ||
        (entry.code && entry.code.includes(q)) ||
        (entry.expiry && entry.expiry.includes(q)) ||
        (entry.deletedAt && entry.deletedAt.includes(q))
      );
    });
  }, [purgedHistory, categoryFilter, searchQuery]);

  const recentRegisteredItems = useMemo(() => {
    return [...items].slice(-3).reverse();
  }, [items]);

  const alertTargets = useMemo(() => {
    const returnItems = [];
    const discountItems = [];
    for (const item of items) {
      const meta = getExpiryMeta(item.expiry, item.category || "식품");
      if (meta.group === "return") returnItems.push(item);
      else if (meta.group === "discount") discountItems.push(item);
    }
    return { returnItems, discountItems };
  }, [items]);

  useEffect(() => {
    const rCount = alertTargets.returnItems.length;
    const dCount = alertTargets.discountItems.length;
    if (rCount === 0 && dCount === 0) return;

    setBannerDismissed(false);

    if (
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "granted"
    ) {
      const todayKey = getTodayKey();
      const signature = `${todayKey}:r=${rCount}:d=${dCount}`;
      try {
        const lastSeen = sessionStorage.getItem(ALERT_SEEN_KEY);
        if (lastSeen !== signature) {
          new Notification("유통기한 매니저 알림", {
            body: `오늘 기준 반품 대상 ${rCount}건, 할인 대상 ${dCount}건이 있습니다.`,
          });
          sessionStorage.setItem(ALERT_SEEN_KEY, signature);
        }
      } catch {
        // 알림 표시 실패 무시
      }
    }
  }, [alertTargets]);

  async function handleRequestNotification() {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    const result = await Notification.requestPermission();
    setNotifPermission(result);
    if (result === "granted") {
      const rCount = alertTargets.returnItems.length;
      const dCount = alertTargets.discountItems.length;
      new Notification("유통기한 매니저 알림 활성화", {
        body:
          rCount > 0 || dCount > 0
            ? `현재 반품 대상 ${rCount}건, 할인 대상 ${dCount}건이 있습니다.`
            : "반품·할인 대상 발생 시 브라우저 알림을 보내드립니다.",
      });
    }
  }

  function handleCodeChange(e) {
    const digitsOnly = e.target.value.replace(/\D/g, "").slice(0, 8);
    setCode(digitsOnly);
    if (formError) setFormError("");
    if (pendingFormDuplicate) setPendingFormDuplicate(null);
  }

  function resetFormFields() {
    setFormError("");
    setAutoFilledNotice("");
    setNewBarcodeNotice("");
    setPendingFormDuplicate(null);
    setBarcode("");
    setCode("");
    setName("");
    setExpiry("");
  }

  function showQuickToast(message) {
    setFormSuccessToast(message);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setFormSuccessToast("");
    }, 3000);
  }

  async function handleCopyItemBarcode(item) {
    const trimmed = String(item?.barcode || "").trim();
    if (!trimmed) {
      showQuickToast(`'${item?.name || "제품"}'에는 등록된 바코드가 없습니다.`);
      return;
    }
    const copied = await copyTextToClipboard(trimmed);
    if (copied) {
      showQuickToast(`바코드 복사됨: ${trimmed} (${item.name})`);
    } else {
      showQuickToast("바코드 복사에 실패했습니다. 직접 선택해 복사해 주세요.");
    }
  }

  function processScannedBarcode(rawScannedValue) {
    const cleaned = String(rawScannedValue || "").trim();
    setBarcode(cleaned);
    if (pendingFormDuplicate) setPendingFormDuplicate(null);
    if (formError) setFormError("");

    if (!cleaned) {
      setAutoFilledNotice("");
      setNewBarcodeNotice("");
      codeInputRef.current?.focus();
      return;
    }

    let matchedEntry = null;
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].barcode && items[i].barcode.trim() === cleaned) {
        matchedEntry = items[i];
        break;
      }
    }

    if (!matchedEntry) {
      for (let i = 0; i < purgedHistory.length; i++) {
        if (purgedHistory[i].barcode && purgedHistory[i].barcode.trim() === cleaned) {
          matchedEntry = purgedHistory[i];
          break;
        }
      }
    }

    if (matchedEntry) {
      if (matchedEntry.code) setCode(matchedEntry.code);
      if (matchedEntry.name) setName(matchedEntry.name);
      if (matchedEntry.category && CATEGORIES.includes(matchedEntry.category)) {
        setCategory(matchedEntry.category);
      }
      setNewBarcodeNotice("");
      setAutoFilledNotice(`기존 등록 품목 조회 완료 (${matchedEntry.name})`);
      setTimeout(() => {
        expiryInputRef.current?.focus();
      }, 30);
    } else {
      setAutoFilledNotice("");
      setCode("");
      setName("");
      setExpiry("");
      setNewBarcodeNotice("기존에 등록되지 않은 새 바코드입니다. 코드·품명·유통기한을 입력해 신규 등록하세요.");
      setTimeout(() => {
        codeInputRef.current?.focus();
      }, 30);
    }
  }

  function handleBarcodeKeyDown(e) {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      processScannedBarcode(barcode);
    }
  }

  function handleApplyManualCameraBarcode(e) {
    e.preventDefault();
    const val = manualCameraBarcode.trim();
    if (!val) return;
    playScanBeep();
    setCameraModalOpen(false);
    processScannedBarcode(val);
  }

  function handleAddItem(e) {
    e.preventDefault();
    const trimmedBarcode = barcode.trim();
    const trimmedName = name.trim();

    if (!trimmedName || !expiry) return;

    if (isPastExpiry(expiry)) {
      setFormError("지난 날짜의 유통기한은 자동 정리 대상이므로 오늘 이후 날짜를 입력해 주세요.");
      return;
    }

    if (code && !/^\d{8}$/.test(code)) {
      setFormError("코드는 8자리 숫자로 입력해 주세요.");
      return;
    }

    const candidate = {
      barcode: trimmedBarcode,
      code,
      name: trimmedName,
      category,
      expiry,
    };

    const exactMatches = items.filter((it) => isExactSameProduct(it, candidate));
    if (exactMatches.length > 0) {
      const removedIds = exactMatches.map((it) => it.id);
      setItems((prev) => prev.filter((it) => !isExactSameProduct(it, candidate)));
      runCloudSyncAction(() => deleteCloudItems(removedIds));
      resetFormFields();
      showQuickToast(`'${trimmedName}'의 모든 항목이 중복되어 자동 삭제되었습니다.`);
      if (continuousScanMode) {
        setTimeout(() => {
          barcodeInputRef.current?.focus();
        }, 40);
      }
      return;
    }

    const dupKey = getDuplicateKey(candidate);
    if (dupKey) {
      const existingMatch = items.find((it) => getDuplicateKey(it) === dupKey);
      if (existingMatch) {
        setFormError("");
        setPendingFormDuplicate({
          existingItem: existingMatch,
          newData: candidate,
        });
        return;
      }
    }

    const newItem = {
      id:
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : String(Date.now()),
      ...candidate,
    };

    const meta = getExpiryMeta(newItem.expiry, newItem.category);
    setItems((prev) => [...prev, newItem]);
    runCloudSyncAction(() => upsertCloudItem(newItem));
    resetFormFields();
    showQuickToast(`'${newItem.name}' 등록 완료 (${meta.label})`);
    if (continuousScanMode) {
      setTimeout(() => {
        barcodeInputRef.current?.focus();
      }, 40);
    }
  }

  function handleOverwriteFormDuplicate() {
    if (!pendingFormDuplicate) return;
    const { existingItem, newData } = pendingFormDuplicate;
    const updatedItem = { ...existingItem, ...newData };
    setItems((prev) =>
      prev.map((it) => (it.id === existingItem.id ? updatedItem : it))
    );
    runCloudSyncAction(() => upsertCloudItem(updatedItem));
    resetFormFields();
    showQuickToast(`'${newData.name}' 정보가 덮어쓰기 되었습니다.`);
    if (continuousScanMode) {
      setTimeout(() => {
        barcodeInputRef.current?.focus();
      }, 40);
    }
  }

  function handleCancelFormDuplicate() {
    setPendingFormDuplicate(null);
  }

  function openEditModal(item) {
    setEditingItem(item);
    setEditBarcode(item.barcode || "");
    setEditCode(item.code || "");
    setEditName(item.name || "");
    setEditCategory(item.category || "식품");
    setEditExpiry(item.expiry || "");
    setEditError("");
  }

  function closeEditModal() {
    setEditingItem(null);
    setEditError("");
  }

  function handleSaveEditedItem(e) {
    e.preventDefault();
    if (!editingItem) return;

    const trimmedName = editName.trim();
    const trimmedBarcode = editBarcode.trim();
    const digitsCode = editCode.replace(/\D/g, "");

    if (!trimmedName || !editExpiry) {
      setEditError("품명과 유통기한은 필수 입력 항목입니다.");
      return;
    }

    if (isPastExpiry(editExpiry)) {
      setEditError("지난 날짜의 유통기한은 자동 정리 대상이므로 오늘 이후 날짜를 입력해 주세요.");
      return;
    }

    if (digitsCode && !/^\d{8}$/.test(digitsCode)) {
      setEditError("코드는 8자리 숫자로 입력해 주세요.");
      return;
    }

    const updatedCandidate = {
      barcode: trimmedBarcode,
      code: digitsCode,
      name: trimmedName,
      category: editCategory,
      expiry: editExpiry,
    };

    const nextKey = getDuplicateKey(updatedCandidate);
    if (nextKey) {
      const conflict = items.find(
        (it) => it.id !== editingItem.id && getDuplicateKey(it) === nextKey
      );
      if (conflict) {
        setEditError(
          `이미 같은 코드(${digitsCode})와 유통기한(${editExpiry})의 제품 '${conflict.name}'이 등록되어 있습니다.`
        );
        return;
      }
    }

    const updatedItem = { ...editingItem, ...updatedCandidate };
    setItems((prev) =>
      prev.map((it) => (it.id === editingItem.id ? updatedItem : it))
    );
    runCloudSyncAction(() => upsertCloudItem(updatedItem));
    closeEditModal();
    showQuickToast(`'${trimmedName}' 정보가 수정되었습니다.`);
  }

  function commitImport(fileName, parsed, errors, strategy) {
    const todayKey = getTodayKey();
    const { activeItems, purgedEntries } = purgePastItems(parsed, todayKey);
    const {
      nextItems,
      removedIds,
      addedCount,
      overwrittenCount,
      skippedDuplicateCount,
      autoDeletedExactCount,
    } = applyImportStrategy(items, activeItems, strategy);
    const notices = [];
    if (purgedEntries.length > 0) {
      notices.push(
        `유통기한이 지난 ${purgedEntries.length}개 행은 자동 정리되어 삭제 이력에 기록되었습니다.`
      );
      setPurgedHistory((h) => [...purgedEntries, ...h]);
    }
    if (autoDeletedExactCount > 0) {
      notices.push(
        `모든 항목이 완전히 중복된 ${autoDeletedExactCount}개 품목이 자동 삭제되었습니다.`
      );
    }

    setItems(nextItems);
    runCloudSyncAction(async () => {
      if (removedIds.length > 0) {
        await deleteCloudItems(removedIds);
      }
      await upsertCloudItems(nextItems);
      if (purgedEntries.length > 0) {
        await insertCloudHistory(purgedEntries);
      }
    });
    setPendingImport(null);
    setImportSummary({
      fileName,
      addedCount,
      overwrittenCount,
      skippedDuplicateCount,
      autoDeletedExactCount,
      notices,
      errors,
    });
  }

  function handleCsvFileChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = String(ev.target?.result || "");
      const { parsed, errors } = parseImportCsv(text);
      const { activeItems } = purgePastItems(parsed, getTodayKey());

      const existingKeys = new Set(items.map(getDuplicateKey).filter(Boolean));
      const seenKeys = new Set();
      const partialDuplicates = [];

      for (const item of activeItems) {
        if (items.some((it) => isExactSameProduct(it, item))) {
          continue;
        }
        const key = getDuplicateKey(item);
        if (!key) continue;
        if (existingKeys.has(key) || seenKeys.has(key)) {
          partialDuplicates.push(item);
        } else {
          seenKeys.add(key);
        }
      }

      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }

      if (partialDuplicates.length > 0) {
        setImportSummary(null);
        setPendingImport({
          fileName: file.name,
          parsed,
          errors,
          duplicates: partialDuplicates,
        });
      } else {
        commitImport(file.name, parsed, errors, "skip");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  function handleDeleteItem(id) {
    setItems((prev) => prev.filter((item) => item.id !== id));
    runCloudSyncAction(() => deleteCloudItem(id));
    if (editingItem?.id === id) {
      closeEditModal();
    }
  }

  function handleClearHistory() {
    setPurgedHistory([]);
    runCloudSyncAction(() => clearCloudHistory());
  }

  function handleDeleteAllData() {
    setItems([]);
    setPurgedHistory([]);
    setPurgedNoticeCount(0);
    setPendingImport(null);
    setImportSummary(null);
    setPendingFormDuplicate(null);
    setConfirmDeleteAll(false);
    closeEditModal();
    runCloudSyncAction(() => clearAllCloudData());

    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(HISTORY_STORAGE_KEY);
      sessionStorage.removeItem(ALERT_SEEN_KEY);
    } catch {
      // 스토리지 접근 제한 시 무시
    }
  }

  async function handleExportCsv(exportPromise) {
    try {
      const saved = await exportPromise;
      if (Capacitor.isNativePlatform() && saved) {
        showQuickToast(`CSV 저장 완료: ${saved}`);
      }
    } catch {
      showQuickToast("CSV 저장 중 오류가 발생했습니다.");
    }
  }

  const hasAlerts = alertTargets.returnItems.length > 0 || alertTargets.discountItems.length > 0;

  const navTabs = [
    {
      key: "register",
      label: "제품 등록",
      icon: PlusCircle,
      badge: null,
      activeColor: "text-blue-600",
      activeBg: "bg-blue-50",
    },
    {
      key: "today",
      label: "TODAY",
      icon: CalendarCheck2,
      badge: totalBadgeCounts.today,
      badgeClass: "bg-indigo-600 text-white",
      activeColor: "text-indigo-700",
      activeBg: "bg-indigo-50",
    },
    {
      key: "return",
      label: "반품",
      icon: RotateCcw,
      badge: totalBadgeCounts.return,
      badgeClass: "bg-amber-500 text-white",
      activeColor: "text-amber-700",
      activeBg: "bg-amber-50",
    },
    {
      key: "discount",
      label: "할인",
      icon: Tag,
      badge: totalBadgeCounts.discount,
      badgeClass: "bg-sky-600 text-white",
      activeColor: "text-sky-700",
      activeBg: "bg-sky-50",
    },
    {
      key: "all",
      label: "전체 재고",
      icon: Package,
      badge: totalBadgeCounts.all,
      badgeClass: "bg-slate-700 text-white",
      activeColor: "text-slate-900",
      activeBg: "bg-slate-100",
    },
    {
      key: "history",
      label: "삭제 이력",
      icon: History,
      badge: totalBadgeCounts.history,
      badgeClass: "bg-rose-500 text-white",
      activeColor: "text-rose-700",
      activeBg: "bg-rose-50",
    },
  ];

  const allTabDisplayedItems = onlySafeInAllTab ? groupedLists.safe : groupedLists.all;

  return (
    <div className="min-h-screen bg-slate-100/80 pb-24 text-slate-900 md:pb-10">
      <header className="sticky top-0 z-30 border-b border-slate-200/90 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white shadow-xs">
              <Package className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900 sm:text-lg">
                유통기한 매니저
              </h1>
              <p className="hidden text-[11px] text-slate-500 sm:block">
                식품(14일 반품 · 60일 할인) · 화장품(14일 반품 · 120일 할인) · 디퓨저(당일 반품 · 120일 할인)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => pullFromCloud(false)}
              disabled={!isSupabaseConfigured || syncStatus === "syncing"}
              title={
                !isSupabaseConfigured
                  ? "로컬 전용 모드 (Supabase 미설정)"
                  : lastSyncedAt
                  ? `마지막 동기화: ${lastSyncedAt} · 클릭하여 새로고침`
                  : "클라우드 동기화 새로고침"
              }
              className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-semibold transition disabled:cursor-default ${
                syncStatus === "synced"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : syncStatus === "syncing"
                  ? "border-blue-200 bg-blue-50 text-blue-700"
                  : syncStatus === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-700"
                  : "border-slate-200 bg-slate-50 text-slate-500"
              }`}
            >
              {syncStatus === "syncing" ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : syncStatus === "local_only" ? (
                <CloudOff className="h-3.5 w-3.5" />
              ) : (
                <Cloud className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {syncStatus === "synced"
                  ? "동기화됨"
                  : syncStatus === "syncing"
                  ? "동기화 중"
                  : syncStatus === "error"
                  ? "오프라인/재시도"
                  : "로컬"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("today")}
              className="cursor-pointer rounded-full bg-indigo-100 px-2.5 py-1 text-xs font-bold text-indigo-800 transition hover:bg-indigo-200/80"
            >
              TODAY {totalBadgeCounts.today}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("return")}
              className="cursor-pointer rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800 transition hover:bg-amber-200/80"
            >
              반품 {totalBadgeCounts.return}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("discount")}
              className="cursor-pointer rounded-full bg-sky-100 px-2.5 py-1 text-xs font-bold text-sky-700 transition hover:bg-sky-200/80"
            >
              할인 {totalBadgeCounts.discount}
            </button>

            {notifPermission !== "unsupported" && (
              <button
                type="button"
                onClick={handleRequestNotification}
                title={notifPermission === "granted" ? "브라우저 알림 켜짐" : "브라우저 알림 켜기"}
                className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition ${
                  notifPermission === "granted"
                    ? "border border-emerald-200 bg-emerald-50 text-emerald-700"
                    : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                {notifPermission === "granted" ? (
                  <>
                    <BellRing className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">알림 켜짐</span>
                  </>
                ) : (
                  <>
                    <Bell className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">알림 켜기</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        <nav
          aria-label="데스크톱 메뉴 탭"
          className="mx-auto hidden max-w-4xl border-t border-slate-100 px-4 md:block"
        >
          <div className="grid grid-cols-6 gap-1.5 py-2">
            {navTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-xs font-bold transition ${
                    isActive
                      ? `${tab.activeBg} ${tab.activeColor} ring-1 ring-inset ring-black/5`
                      : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{tab.label}</span>
                  {tab.badge !== null && tab.badge > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-extrabold ${
                        isActive ? tab.badgeClass : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-4xl space-y-4 px-4 pt-4">
        {formSuccessToast && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 shadow-2xs">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{formSuccessToast}</span>
            </div>
            <button
              type="button"
              onClick={() => setFormSuccessToast("")}
              aria-label="안내 닫기"
              className="cursor-pointer rounded p-0.5 text-emerald-700 hover:bg-emerald-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {purgedNoticeCount > 0 && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-700 shadow-2xs">
            <p>
              유통기한이 지난 품목{" "}
              <span className="font-bold text-slate-900">{purgedNoticeCount}건</span>을 자동 삭제하고 이력에 남겼습니다.
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab("history")}
                className="cursor-pointer rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
              >
                이력 보기
              </button>
              <button
                type="button"
                onClick={() => setPurgedNoticeCount(0)}
                className="cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                확인
              </button>
            </div>
          </div>
        )}

        {hasAlerts && !bannerDismissed && (
          <div className="flex flex-col justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3.5 text-amber-950 shadow-2xs sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5 text-xs sm:text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div className="space-y-0.5">
                <p className="font-bold">오늘 기준 조치 필요 품목 알림</p>
                <p className="text-xs text-amber-900">
                  TODAY 시작 <span className="font-bold">{totalBadgeCounts.today}건</span> · 반품 대상{" "}
                  <span className="font-bold">{alertTargets.returnItems.length}건</span> · 할인 대상{" "}
                  <span className="font-bold">{alertTargets.discountItems.length}건</span>이 있습니다.
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {totalBadgeCounts.today > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab("today")}
                  className="min-h-[34px] cursor-pointer rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-700"
                >
                  TODAY 열기
                </button>
              )}
              {alertTargets.returnItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab("return")}
                  className="min-h-[34px] cursor-pointer rounded-xl bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-700"
                >
                  반품 탭 열기
                </button>
              )}
              {alertTargets.discountItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab("discount")}
                  className="min-h-[34px] cursor-pointer rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-700"
                >
                  할인 탭 열기
                </button>
              )}
              <button
                type="button"
                onClick={() => setBannerDismissed(true)}
                aria-label="알림 배너 닫기"
                className="cursor-pointer rounded-lg p-1.5 text-amber-800 hover:bg-amber-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* 1. [제품 등록] 탭 화면 */}
        {activeTab === "register" && (
          <div className="space-y-4">
            <form
              onSubmit={handleAddItem}
              className="space-y-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs sm:p-5"
            >
              <div className="flex flex-col justify-between gap-2.5 border-b border-slate-100 pb-3 sm:flex-row sm:items-center">
                <div>
                  <h2 className="text-base font-bold text-slate-900">새 제품 등록</h2>
                  <p className="text-xs text-slate-500">
                    기존 등록 바코드는 품명·코드·분류가 자동 입력되며, 모든 항목이 중복되면 자동 삭제됩니다.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {cameraPermissionState !== "unsupported" && (
                    <button
                      type="button"
                      onClick={() => requestCameraAccess(false)}
                      className={`inline-flex min-h-[34px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        cameraPermissionState === "granted"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : cameraPermissionState === "denied"
                          ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>
                        {cameraPermissionState === "granted"
                          ? "카메라 권한 허용됨"
                          : cameraPermissionState === "denied"
                          ? "카메라 권한 거부됨 (재요청)"
                          : "카메라 권한 요청"}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    role="switch"
                    aria-checked={continuousScanMode}
                    onClick={() => {
                      const next = !continuousScanMode;
                      setContinuousScanMode(next);
                      if (next) {
                        setTimeout(() => barcodeInputRef.current?.focus(), 30);
                      }
                    }}
                    className={`inline-flex min-h-[34px] shrink-0 cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      continuousScanMode
                        ? "border-blue-200 bg-blue-50 text-blue-700"
                        : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    <Zap
                      className={`h-3.5 w-3.5 ${
                        continuousScanMode ? "fill-blue-600 text-blue-600" : "text-slate-400"
                      }`}
                    />
                    <span>연속 스캔 모드</span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-extrabold ${
                        continuousScanMode
                          ? "bg-blue-600 text-white"
                          : "bg-slate-200 text-slate-600"
                      }`}
                    >
                      {continuousScanMode ? "ON" : "OFF"}
                    </span>
                  </button>
                </div>
              </div>

              {autoFilledNotice && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-semibold text-indigo-800">
                  <div className="flex items-center gap-2">
                    <ScanBarcode className="h-4 w-4 shrink-0 text-indigo-600" />
                    <span>{autoFilledNotice} — 유통기한만 입력 후 등록하세요.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAutoFilledNotice("")}
                    className="cursor-pointer rounded p-0.5 text-indigo-600 hover:bg-indigo-100"
                    aria-label="자동 채움 안내 닫기"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {newBarcodeNotice && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-900">
                  <div className="flex items-center gap-2">
                    <PlusCircle className="h-4 w-4 shrink-0 text-amber-600" />
                    <span>{newBarcodeNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setNewBarcodeNotice("")}
                    className="cursor-pointer rounded p-0.5 text-amber-700 hover:bg-amber-100"
                    aria-label="신규 바코드 안내 닫기"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-6">
                <div className="sm:col-span-3">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor="item-barcode"
                      className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"
                    >
                      <span>바코드 (리더기 스캔 가능)</span>
                    </label>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                        isBarcodeFocused
                          ? "bg-emerald-100 text-emerald-700 ring-1 ring-emerald-200"
                          : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isBarcodeFocused ? "animate-pulse bg-emerald-500" : "bg-slate-400"
                        }`}
                      />
                      {isBarcodeFocused ? "스캔 대기 중" : "빠른 바코드 스캔"}
                    </span>
                  </div>

                  <div className="flex items-stretch gap-1.5">
                    <div className="relative flex-1">
                      <ScanBarcode
                        className={`pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 transition ${
                          isBarcodeFocused ? "text-blue-600" : "text-slate-400"
                        }`}
                      />
                      <input
                        ref={barcodeInputRef}
                        id="item-barcode"
                        type="text"
                        value={barcode}
                        onFocus={() => setIsBarcodeFocused(true)}
                        onBlur={() => setIsBarcodeFocused(false)}
                        onKeyDown={handleBarcodeKeyDown}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setBarcode(nextVal);
                          if (pendingFormDuplicate) setPendingFormDuplicate(null);
                          if (autoFilledNotice) setAutoFilledNotice("");
                          if (newBarcodeNotice) setNewBarcodeNotice("");

                          const trimmed = nextVal.trim();
                          if (trimmed.length >= 6) {
                            processScannedBarcode(trimmed);
                          }
                        }}
                        placeholder="스캐너로 찍거나 번호 입력"
                        className={`w-full rounded-xl border py-2.5 pr-3 pl-9 font-mono text-sm outline-none transition ${
                          isBarcodeFocused
                            ? "border-blue-500 bg-blue-50/20 ring-2 ring-blue-500/20"
                            : "border-slate-300 bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                        }`}
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => setCameraModalOpen(true)}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-800 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 active:scale-[0.98]"
                    >
                      <Camera className="h-4 w-4 text-blue-600" />
                      <span>카메라 스캔</span>
                    </button>
                  </div>
                </div>

                <div className="sm:col-span-3">
                  <label
                    htmlFor="item-code"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    코드 (8자리 숫자)
                  </label>
                  <input
                    ref={codeInputRef}
                    id="item-code"
                    type="text"
                    inputMode="numeric"
                    pattern="\d{8}"
                    maxLength={8}
                    value={code}
                    onChange={handleCodeChange}
                    placeholder="예: 10203040"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label
                    htmlFor="item-category"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    분류
                  </label>
                  <select
                    id="item-category"
                    value={category}
                    onChange={(e) => {
                      setCategory(e.target.value);
                      if (pendingFormDuplicate) setPendingFormDuplicate(null);
                    }}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat} ({getCategoryGuideText(cat)})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-4">
                  <label
                    htmlFor="item-name"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    품명 *
                  </label>
                  <input
                    ref={nameInputRef}
                    id="item-name"
                    type="text"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (pendingFormDuplicate) setPendingFormDuplicate(null);
                    }}
                    placeholder={
                      category === "디퓨저"
                        ? "예: 시트러스 포레스트 디퓨저 200ml"
                        : category === "화장품"
                        ? "예: 진정 에센스 100ml"
                        : "예: 유기농 두유 24입"
                    }
                    required
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label
                    htmlFor="item-expiry"
                    className="mb-1 block text-xs font-semibold text-slate-600"
                  >
                    유통기한 *
                  </label>
                  <input
                    ref={expiryInputRef}
                    id="item-expiry"
                    type="date"
                    value={expiry}
                    onChange={(e) => {
                      setExpiry(e.target.value);
                      if (pendingFormDuplicate) setPendingFormDuplicate(null);
                    }}
                    required
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>

                <div className="flex items-end sm:col-span-3">
                  <button
                    type="submit"
                    className="min-h-[44px] w-full cursor-pointer rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white shadow-xs transition hover:bg-blue-700 active:scale-[0.99]"
                  >
                    제품 등록하기
                  </button>
                </div>
              </div>

              {formError && (
                <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600">
                  {formError}
                </p>
              )}

              {pendingFormDuplicate && (
                <div className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs">
                  <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                    <div className="space-y-0.5">
                      <p className="font-bold text-amber-950">
                        이미 같은 코드({pendingFormDuplicate.newData.code})와 유통기한(
                        {pendingFormDuplicate.newData.expiry})의 제품이 등록되어 있습니다.
                      </p>
                      <p className="text-amber-900">
                        기존:{" "}
                        <span className="font-semibold">
                          {pendingFormDuplicate.existingItem.name}
                        </span>{" "}
                        ({pendingFormDuplicate.existingItem.category}) → 새 입력:{" "}
                        <span className="font-semibold">{pendingFormDuplicate.newData.name}</span> (
                        {pendingFormDuplicate.newData.category})
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        onClick={handleOverwriteFormDuplicate}
                        className="min-h-[36px] cursor-pointer rounded-xl bg-amber-600 px-3.5 py-1.5 font-semibold text-white transition hover:bg-amber-700"
                      >
                        덮어쓰기
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelFormDuplicate}
                        className="min-h-[36px] cursor-pointer rounded-xl border border-amber-300 bg-white px-3.5 py-1.5 font-semibold text-amber-900 transition hover:bg-amber-100"
                      >
                        취소
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </form>

            <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs sm:p-5">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <FileSpreadsheet className="h-4 w-4 text-slate-700" />
                    <h2 className="text-sm font-bold text-slate-900">CSV 파일 일괄 등록</h2>
                  </div>
                  <p className="text-xs text-slate-500">
                    열 순서:{" "}
                    <span className="font-medium text-slate-700">
                      바코드, 코드(8자리), 품명, 분류(식품/화장품/디퓨저), 유통기한(YYYY-MM-DD)
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleExportCsv(downloadUploadTemplateCsv())}
                    className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>양식 다운로드</span>
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvFileChange}
                    className="hidden"
                    id="csv-upload-input"
                  />
                  <label
                    htmlFor="csv-upload-input"
                    className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>CSV 업로드</span>
                  </label>
                </div>
              </div>

              {pendingImport && (
                <div className="mt-3.5 space-y-3 rounded-xl border border-amber-300 bg-amber-50/90 p-3.5 text-xs">
                  <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                    <div>
                      <p className="font-bold text-amber-950">
                        중복 제품 {pendingImport.duplicates.length}건 발견 (동일 8자리 코드 + 유통기한)
                      </p>
                      <p className="text-amber-900">
                        [{pendingImport.fileName}] 이미 등록된 항목과 겹치는 데이터를 어떻게 처리할까요?
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          commitImport(
                            pendingImport.fileName,
                            pendingImport.parsed,
                            pendingImport.errors,
                            "overwrite"
                          )
                        }
                        className="min-h-[34px] cursor-pointer rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white transition hover:bg-amber-700"
                      >
                        덮어쓰기
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          commitImport(
                            pendingImport.fileName,
                            pendingImport.parsed,
                            pendingImport.errors,
                            "skip"
                          )
                        }
                        className="min-h-[34px] cursor-pointer rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-semibold text-amber-950 transition hover:bg-amber-100"
                      >
                        건너뛰기
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingImport(null)}
                        className="min-h-[34px] cursor-pointer rounded-lg px-2.5 py-1.5 font-medium text-amber-800 hover:bg-amber-100"
                      >
                        취소
                      </button>
                    </div>
                  </div>

                  <ul className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-amber-200 bg-white/90 p-2.5 text-[11px] text-slate-700">
                    {pendingImport.duplicates.map((dup, idx) => (
                      <li key={`${dup.code}-${dup.expiry}-${idx}`}>
                        · 코드 <span className="font-mono font-semibold">{dup.code}</span> / 유통기한{" "}
                        <span className="font-semibold">{dup.expiry}</span> — {dup.name} ({dup.category})
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {importSummary && (
                <div className="mt-3.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-slate-800">
                      [{importSummary.fileName}] 신규 {importSummary.addedCount}건 등록
                      {importSummary.overwrittenCount > 0 &&
                        ` · 덮어쓰기 ${importSummary.overwrittenCount}건`}
                      {importSummary.skippedDuplicateCount > 0 &&
                        ` · 중복 건너뜀 ${importSummary.skippedDuplicateCount}건`}
                      {importSummary.autoDeletedExactCount > 0 &&
                        ` · 완전중복 자동삭제 ${importSummary.autoDeletedExactCount}건`}
                      {importSummary.errors.length > 0 && ` · 오류 ${importSummary.errors.length}건`}
                    </p>
                    <button
                      type="button"
                      onClick={() => setImportSummary(null)}
                      className="cursor-pointer text-[11px] font-medium text-slate-500 hover:text-slate-800"
                    >
                      닫기
                    </button>
                  </div>
                  {importSummary.notices?.length > 0 && (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-slate-600">
                      {importSummary.notices.map((notice, idx) => (
                        <li key={idx}>{notice}</li>
                      ))}
                    </ul>
                  )}
                  {importSummary.errors.length > 0 && (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-rose-600">
                      {importSummary.errors.map((err, idx) => (
                        <li key={idx}>{err}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {recentRegisteredItems.length > 0 && (
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-xs font-bold text-slate-600">최근 등록된 제품</h3>
                  <button
                    type="button"
                    onClick={() => setActiveTab("all")}
                    className="cursor-pointer text-xs font-semibold text-blue-600 hover:underline"
                  >
                    전체 재고 보기 ({items.length}건) →
                  </button>
                </div>
                <ul className="space-y-2">
                  {recentRegisteredItems.map((item) => (
                    <ProductCard
                      key={item.id}
                      item={item}
                      onEdit={openEditModal}
                      onDelete={handleDeleteItem}
                    />
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* 2. [TODAY] 탭 화면 */}
        {activeTab === "today" && (
          <div className="space-y-4">
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 via-blue-50/70 to-amber-50/50 p-4 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-white">
                    <CalendarCheck2 className="h-4 w-4" />
                  </span>
                  <h2 className="text-base font-bold text-indigo-950">
                    TODAY 시작 반품 · 할인 ({groupedLists.today.length}건)
                  </h2>
                  {groupedLists.todayReturn.length > 0 && (
                    <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-extrabold text-white">
                      반품 시작 {groupedLists.todayReturn.length}건
                    </span>
                  )}
                  {groupedLists.todayDiscount.length > 0 && (
                    <span className="rounded-full bg-yellow-300 px-2.5 py-0.5 text-[11px] font-extrabold text-yellow-950">
                      할인 시작 {groupedLists.todayDiscount.length}건
                    </span>
                  )}
                </div>
                <p className="text-xs text-indigo-950/90">
                  오늘 반품이 시작되는 품목(<span className="font-bold text-rose-700">붉은색 음영</span>: 식품·화장품 D-14, 디퓨저 D-Day)과 오늘 할인이 시작되는 품목(<span className="font-bold text-yellow-900">노란색 음영</span>: 식품 D-60, 화장품·디퓨저 D-120)입니다. 항목을 누르면 바코드가 복사됩니다.
                </p>
              </div>

              <button
                type="button"
                onClick={() => handleExportCsv(downloadListCsv(groupedLists.today, "TODAY_시작_리스트"))}
                disabled={groupedLists.today.length === 0}
                className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" />
                <span>TODAY CSV 다운로드 ({groupedLists.today.length})</span>
              </button>
            </div>

            <FilterAndSearchBar
              categoryFilter={categoryFilter}
              onCategoryChange={setCategoryFilter}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              sortBy={todaySortBy}
              onSortChange={setTodaySortBy}
              placeholder="TODAY 대상 품명, 8자리 코드, 바코드 검색..."
            />

            {groupedLists.today.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-indigo-300 bg-white py-14 text-center">
                <p className="text-sm font-semibold text-slate-700">
                  오늘 시작하는 반품 또는 할인 대상 제품이 없습니다.
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  반품 시작일(D-14 / D-Day) 또는 할인 시작일(D-60 / D-120)에 도달한 제품이 자동으로 이곳에 모입니다.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {groupedLists.todayReturn.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 px-1">
                      <span className="h-2.5 w-2.5 rounded-full bg-rose-600" />
                      <h3 className="text-xs font-bold text-rose-800">
                        오늘 반품 시작 ({groupedLists.todayReturn.length}건)
                      </h3>
                    </div>
                    <ul className="space-y-2.5">
                      {groupedLists.todayReturn.map((item) => (
                        <ProductCard
                          key={item.id}
                          item={item}
                          onEdit={openEditModal}
                          onDelete={handleDeleteItem}
                          onCopyBarcode={handleCopyItemBarcode}
                          copyBarcodeOnCardClick
                          highlightReturnDDay
                          highlightDiscountStartToday
                        />
                      ))}
                    </ul>
                  </div>
                )}

                {groupedLists.todayDiscount.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 px-1">
                      <span className="h-2.5 w-2.5 rounded-full bg-yellow-400 ring-1 ring-yellow-600/40" />
                      <h3 className="text-xs font-bold text-yellow-900">
                        오늘 할인 시작 ({groupedLists.todayDiscount.length}건)
                      </h3>
                    </div>
                    <ul className="space-y-2.5">
                      {groupedLists.todayDiscount.map((item) => (
                        <ProductCard
                          key={item.id}
                          item={item}
                          onEdit={openEditModal}
                          onDelete={handleDeleteItem}
                          onCopyBarcode={handleCopyItemBarcode}
                          copyBarcodeOnCardClick
                          highlightReturnDDay
                          highlightDiscountStartToday
                        />
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 3. [반품] 탭 화면 */}
        {activeTab === "return" && (
          <div className="space-y-4">
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50 to-orange-50/70 p-4 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500 text-white">
                    <RotateCcw className="h-4 w-4" />
                  </span>
                  <h2 className="text-base font-bold text-amber-950">
                    반품 대상 리스트 ({groupedLists.return.length}건)
                  </h2>
                  {returnHighlightCount > 0 && (
                    <span className="rounded-full bg-rose-600 px-2.5 py-0.5 text-[11px] font-extrabold text-white">
                      붉은색 음영 강조 {returnHighlightCount}건
                    </span>
                  )}
                </div>
                <p className="text-xs text-amber-900">
                  식품·화장품은 <span className="font-bold">14일(2주) 이내</span>, 디퓨저는{" "}
                  <span className="font-bold">유통기한 당일</span> 반품 대상이며, 붉은색 음영은 식품·화장품{" "}
                  <span className="font-bold">2주 전(D-14)</span>, 디퓨저{" "}
                  <span className="font-bold">당일(D-Day)</span>에 표시됩니다.
                </p>
              </div>

              <button
                type="button"
                onClick={() => handleExportCsv(downloadListCsv(groupedLists.return, "반품_리스트"))}
                disabled={groupedLists.return.length === 0}
                className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" />
                <span>반품 CSV 다운로드 ({groupedLists.return.length})</span>
              </button>
            </div>

            <FilterAndSearchBar
              categoryFilter={categoryFilter}
              onCategoryChange={setCategoryFilter}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              sortBy={returnSortBy}
              onSortChange={setReturnSortBy}
              placeholder="반품 대상 품명, 8자리 코드, 바코드 검색..."
            />

            {groupedLists.return.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-amber-300 bg-white py-14 text-center">
                <p className="text-sm font-semibold text-slate-700">반품 대상 제품이 없습니다.</p>
                <p className="mt-1 text-xs text-slate-500">
                  반품 기준일 이내로 진입한 품목이 자동으로 이곳에 표시됩니다.
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {groupedLists.return.map((item) => (
                  <ProductCard
                    key={item.id}
                    item={item}
                    onEdit={openEditModal}
                    onDelete={handleDeleteItem}
                    onCopyBarcode={handleCopyItemBarcode}
                    copyBarcodeOnCardClick
                    highlightReturnDDay
                  />
                ))}
              </ul>
            )}
          </div>
        )}

        {/* 4. [할인] 탭 화면 */}
        {activeTab === "discount" && (
          <div className="space-y-4">
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-sky-200 bg-gradient-to-br from-sky-50 to-blue-50/70 p-4 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-sky-600 text-white">
                    <Tag className="h-4 w-4" />
                  </span>
                  <h2 className="text-base font-bold text-sky-950">
                    할인 대상 리스트 ({groupedLists.discount.length}건)
                  </h2>
                  {todayDiscountStartCount > 0 && (
                    <span className="rounded-full bg-yellow-300 px-2.5 py-0.5 text-[11px] font-extrabold text-yellow-950">
                      할인 시작 음영 {todayDiscountStartCount}건
                    </span>
                  )}
                </div>
                <p className="text-xs text-sky-900">
                  식품 <span className="font-bold">60일(2개월)</span> · 화장품·디퓨저{" "}
                  <span className="font-bold">120일(4개월)</span> 이내 품목이며, 노란색 음영은 식품{" "}
                  <span className="font-bold">2개월 전(D-60)</span>, 화장품·디퓨저{" "}
                  <span className="font-bold">4개월 전(D-120)</span>에 표시됩니다.
                </p>
              </div>

              <button
                type="button"
                onClick={() => handleExportCsv(downloadListCsv(groupedLists.discount, "할인_리스트"))}
                disabled={groupedLists.discount.length === 0}
                className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" />
                <span>할인 CSV 다운로드 ({groupedLists.discount.length})</span>
              </button>
            </div>

            <FilterAndSearchBar
              categoryFilter={categoryFilter}
              onCategoryChange={setCategoryFilter}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              sortBy={discountSortBy}
              onSortChange={setDiscountSortBy}
              placeholder="할인 대상 품명, 8자리 코드, 바코드 검색..."
            />

            {groupedLists.discount.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-sky-300 bg-white py-14 text-center">
                <p className="text-sm font-semibold text-slate-700">할인 대상 제품이 없습니다.</p>
                <p className="mt-1 text-xs text-slate-500">
                  할인 기준일 이내로 진입한 제품이 자동으로 이곳에 분류됩니다.
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {groupedLists.discount.map((item) => (
                  <ProductCard
                    key={item.id}
                    item={item}
                    onEdit={openEditModal}
                    onDelete={handleDeleteItem}
                    onCopyBarcode={handleCopyItemBarcode}
                    copyBarcodeOnCardClick
                    highlightDiscountStartToday
                  />
                ))}
              </ul>
            )}
          </div>
        )}

        {/* 5. [전체 재고] 탭 화면 */}
        {activeTab === "all" && (
          <div className="space-y-4">
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white">
                    <Package className="h-4 w-4" />
                  </span>
                  <h2 className="text-base font-bold text-slate-900">
                    전체 재고 현황 ({allTabDisplayedItems.length}건)
                  </h2>
                </div>
                <p className="text-xs text-slate-500">
                  유통기한이 가까운 순서대로 정렬됩니다. (여유 품목 {groupedLists.safe.length}건 포함)
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleExportCsv(downloadListCsv(allTabDisplayedItems, "전체_재고_리스트"))
                  }
                  disabled={allTabDisplayedItems.length === 0}
                  className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>목록 CSV 다운로드 ({allTabDisplayedItems.length})</span>
                </button>

                {!confirmDeleteAll ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteAll(true)}
                    disabled={items.length === 0 && purgedHistory.length === 0}
                    className="inline-flex min-h-[38px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>전체 삭제</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-2.5 py-1">
                    <span className="text-[11px] font-bold text-rose-800">
                      재고·이력 모두 삭제할까요?
                    </span>
                    <button
                      type="button"
                      onClick={handleDeleteAllData}
                      className="cursor-pointer rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-700"
                    >
                      정말 삭제
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteAll(false)}
                      className="cursor-pointer rounded-lg px-2 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                    >
                      취소
                    </button>
                  </div>
                )}
              </div>
            </div>

            <FilterAndSearchBar
              categoryFilter={categoryFilter}
              onCategoryChange={setCategoryFilter}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              placeholder="전체 재고 품명, 8자리 코드, 바코드 검색..."
              extraRight={
                <button
                  type="button"
                  onClick={() => setOnlySafeInAllTab((prev) => !prev)}
                  className={`min-h-[36px] cursor-pointer rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                    onlySafeInAllTab
                      ? "bg-emerald-600 text-white"
                      : "border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {onlySafeInAllTab
                    ? `✓ 여유 품목만 보는 중 (${groupedLists.safe.length})`
                    : `여유 품목만 보기 (${groupedLists.safe.length})`}
                </button>
              }
            />

            {allTabDisplayedItems.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center">
                <p className="text-sm font-semibold text-slate-700">표시할 제품이 없습니다.</p>
                <button
                  type="button"
                  onClick={() => setActiveTab("register")}
                  className="mt-3 cursor-pointer rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  + 새 제품 등록하러 가기
                </button>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {allTabDisplayedItems.map((item) => (
                  <ProductCard
                    key={item.id}
                    item={item}
                    onEdit={openEditModal}
                    onDelete={handleDeleteItem}
                  />
                ))}
              </ul>
            )}
          </div>
        )}

        {/* 6. [삭제 이력] 탭 화면 */}
        {activeTab === "history" && (
          <div className="space-y-4">
            <div className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-rose-600 text-white">
                    <History className="h-4 w-4" />
                  </span>
                  <h2 className="text-base font-bold text-slate-900">
                    자동 삭제 이력 ({filteredHistory.length}건)
                  </h2>
                </div>
                <p className="text-xs text-slate-500">
                  유통기한이 지나 자동 정리된 지난 품목의 품명, 코드, 유통기한, 삭제일을 기록합니다.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleExportCsv(downloadPurgedHistoryCsv(filteredHistory))}
                  disabled={filteredHistory.length === 0}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>이력 CSV</span>
                </button>
                <button
                  type="button"
                  onClick={handleClearHistory}
                  disabled={purgedHistory.length === 0}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>이력 비우기</span>
                </button>
              </div>
            </div>

            <FilterAndSearchBar
              categoryFilter={categoryFilter}
              onCategoryChange={setCategoryFilter}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              placeholder="삭제 이력 품명, 코드, 유통기한, 삭제일 검색..."
            />

            {filteredHistory.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center text-xs text-slate-500">
                자동 삭제된 지난 품목 이력이 없습니다.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-2xs">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 font-bold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">품명</th>
                      <th className="px-4 py-3">코드</th>
                      <th className="px-4 py-3">유통기한</th>
                      <th className="px-4 py-3">삭제일</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white text-slate-800">
                    {filteredHistory.map((entry) => (
                      <tr key={entry.id} className="hover:bg-slate-50/80">
                        <td className="px-4 py-3 font-medium">
                          <span
                            className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${getCategoryBadgeClass(
                              entry.category || "식품"
                            )}`}
                          >
                            {entry.category || "식품"}
                          </span>
                          {entry.name}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-600">
                          {entry.code || "-"}
                        </td>
                        <td className="px-4 py-3 font-medium text-rose-700">{entry.expiry}</td>
                        <td className="px-4 py-3 text-slate-600">{entry.deletedAt}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </main>

      {/* 개별 품목 수정 모달 */}
      {editingItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-item-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
        >
          <form
            onSubmit={handleSaveEditedItem}
            className="w-full max-w-md space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-white">
                  <Pencil className="h-4 w-4" />
                </span>
                <div>
                  <h3 id="edit-item-modal-title" className="text-sm font-bold text-slate-900">
                    제품 정보 수정
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    변경 저장 시 반품·할인 상태가 즉시 재계산됩니다.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeEditModal}
                aria-label="수정 창 닫기"
                className="cursor-pointer rounded-xl p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label htmlFor="edit-name" className="mb-1 block font-semibold text-slate-700">
                  품명 *
                </label>
                <input
                  id="edit-name"
                  type="text"
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value);
                    if (editError) setEditError("");
                  }}
                  required
                  className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-category" className="mb-1 block font-semibold text-slate-700">
                    분류
                  </label>
                  <select
                    id="edit-category"
                    value={editCategory}
                    onChange={(e) => {
                      setEditCategory(e.target.value);
                      if (editError) setEditError("");
                    }}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-medium outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  >
                    {CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="edit-expiry" className="mb-1 block font-semibold text-slate-700">
                    유통기한 *
                  </label>
                  <input
                    id="edit-expiry"
                    type="date"
                    value={editExpiry}
                    onChange={(e) => {
                      setEditExpiry(e.target.value);
                      if (editError) setEditError("");
                    }}
                    required
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-code" className="mb-1 block font-semibold text-slate-700">
                    코드 (8자리 숫자)
                  </label>
                  <input
                    id="edit-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={8}
                    value={editCode}
                    onChange={(e) => {
                      setEditCode(e.target.value.replace(/\D/g, "").slice(0, 8));
                      if (editError) setEditError("");
                    }}
                    placeholder="예: 10203040"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 font-mono text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>

                <div>
                  <label htmlFor="edit-barcode" className="mb-1 block font-semibold text-slate-700">
                    바코드
                  </label>
                  <input
                    id="edit-barcode"
                    type="text"
                    value={editBarcode}
                    onChange={(e) => {
                      setEditBarcode(e.target.value);
                      if (editError) setEditError("");
                    }}
                    placeholder="선택 입력"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2.5 font-mono text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                  />
                </div>
              </div>
            </div>

            {editError && (
              <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-600">
                {editError}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={closeEditModal}
                className="min-h-[38px] cursor-pointer rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                취소
              </button>
              <button
                type="submit"
                className="min-h-[38px] cursor-pointer rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-700"
              >
                변경사항 저장
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 내장 카메라 바코드 스캐너 모달 */}
      {cameraModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="camera-scanner-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
        >
          <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-blue-600 text-white">
                  <Camera className="h-4 w-4" />
                </span>
                <div>
                  <h3 id="camera-scanner-title" className="text-sm font-bold text-slate-900">
                    카메라 바코드 스캐너
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    사각형 가이드 안에 바코드를 비춰주세요 (EAN-13, UPC, Code128, QR)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCameraModalOpen(false)}
                aria-label="카메라 스캐너 닫기"
                className="cursor-pointer rounded-xl p-2 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3.5 p-4">
              <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-slate-900">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="h-full w-full object-cover"
                />
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
                  <div className="relative h-32 w-full max-w-[260px] rounded-2xl border-2 border-white/85 shadow-[0_0_0_9999px_rgba(15,23,42,0.42)]">
                    <div className="absolute top-1/2 right-3 left-3 h-0.5 -translate-y-1/2 animate-pulse bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.9)]" />
                  </div>
                  <span className="mt-3 rounded-full bg-slate-900/75 px-3 py-1 text-[11px] font-semibold text-white">
                    바코드를 중앙 빨간 선에 맞춰주세요
                  </span>
                </div>
              </div>

              {cameraStatusError && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="font-semibold">{cameraStatusError}</p>
                </div>
              )}

              <form onSubmit={handleApplyManualCameraBarcode} className="flex gap-2">
                <input
                  type="text"
                  value={manualCameraBarcode}
                  onChange={(e) => setManualCameraBarcode(e.target.value)}
                  placeholder="인식이 안 될 경우 바코드 번호 직접 입력"
                  className="flex-1 rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                />
                <button
                  type="submit"
                  className="cursor-pointer rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-slate-800"
                >
                  적용
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      <nav
        aria-label="하단 앱 메뉴 탭"
        className="fixed right-0 bottom-0 left-0 z-40 border-t border-slate-200/90 bg-white/95 px-1 pt-1.5 pb-2 backdrop-blur-md md:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-6 gap-0.5">
          {navTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`relative flex min-h-[52px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl px-0.5 py-1.5 transition active:scale-95 ${
                  isActive
                    ? `${tab.activeBg} ${tab.activeColor}`
                    : "text-slate-500 hover:bg-slate-100/70 hover:text-slate-800"
                }`}
              >
                <div className="relative">
                  <Icon className="h-4 w-4" />
                  {tab.badge !== null && tab.badge > 0 && (
                    <span
                      className={`absolute -top-1.5 -right-2.5 flex h-4 min-w-[15px] items-center justify-center rounded-full px-1 text-[9px] leading-none font-extrabold ${tab.badgeClass}`}
                    >
                      {tab.badge > 99 ? "99+" : tab.badge}
                    </span>
                  )}
                </div>
                <span className="text-[10px] leading-none font-bold">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}