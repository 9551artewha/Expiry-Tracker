import { supabase, isSupabaseConfigured } from "./supabaseClient";

const ITEMS_TABLE = "expiry_items";
const HISTORY_TABLE = "expiry_history";

function toDbItem(item) {
  return {
    id: String(item.id),
    barcode: item.barcode || "",
    code: item.code || "",
    name: item.name || "",
    category: item.category || "식품",
    expiry: item.expiry || "",
    updated_at: new Date().toISOString(),
    deleted_at: null,
  };
}

function fromDbItem(row) {
  return {
    id: row.id,
    barcode: row.barcode || "",
    code: row.code || "",
    name: row.name || "",
    category: row.category || "식품",
    expiry: row.expiry || "",
  };
}

function toDbHistory(entry) {
  return {
    id: String(entry.id),
    name: entry.name || "",
    code: entry.code || "",
    expiry: entry.expiry || "",
    category: entry.category || "식품",
    barcode: entry.barcode || "",
    deleted_at: entry.deletedAt || "",
  };
}

function fromDbHistory(row) {
  return {
    id: row.id,
    name: row.name || "",
    code: row.code || "",
    expiry: row.expiry || "",
    category: row.category || "식품",
    barcode: row.barcode || "",
    deletedAt: row.deleted_at || "",
  };
}

export async function fetchCloudState() {
  if (!isSupabaseConfigured || !supabase) return null;

  const [itemsRes, historyRes] = await Promise.all([
    supabase
      .from(ITEMS_TABLE)
      .select("*")
      .is("deleted_at", null)
      .order("expiry", { ascending: true }),
    supabase
      .from(HISTORY_TABLE)
      .select("*")
      .order("created_at", { ascending: false }),
  ]);

  if (itemsRes.error || historyRes.error) {
    throw itemsRes.error || historyRes.error;
  }

  return {
    items: (itemsRes.data || []).map(fromDbItem),
    purgedHistory: (historyRes.data || []).map(fromDbHistory),
  };
}

export async function upsertCloudItem(item) {
  if (!isSupabaseConfigured || !supabase || !item) return;
  const { error } = await supabase
    .from(ITEMS_TABLE)
    .upsert(toDbItem(item), { onConflict: "id" });
  if (error) throw error;
}

export async function upsertCloudItems(items) {
  if (!isSupabaseConfigured || !supabase || !Array.isArray(items) || items.length === 0) return;
  const payload = items.map(toDbItem);
  const { error } = await supabase
    .from(ITEMS_TABLE)
    .upsert(payload, { onConflict: "id" });
  if (error) throw error;
}

export async function deleteCloudItem(id) {
  if (!isSupabaseConfigured || !supabase || !id) return;
  const { error } = await supabase
    .from(ITEMS_TABLE)
    .update({
      deleted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", String(id));
  if (error) throw error;
}

export async function insertCloudHistory(entries) {
  if (!isSupabaseConfigured || !supabase || !Array.isArray(entries) || entries.length === 0) return;
  const payload = entries.map(toDbHistory);
  const { error } = await supabase
    .from(HISTORY_TABLE)
    .upsert(payload, { onConflict: "id" });
  if (error) throw error;
}

export async function clearCloudHistory() {
  if (!isSupabaseConfigured || !supabase) return;
  const { error } = await supabase.from(HISTORY_TABLE).delete().neq("id", "");
  if (error) throw error;
}

export async function deleteCloudItems(ids) {
  if (!isSupabaseConfigured || !supabase || !Array.isArray(ids) || ids.length === 0) return;
  const cleanIds = ids.map(String).filter(Boolean);
  const { error } = await supabase
    .from(ITEMS_TABLE)
    .update({
      deleted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .in("id", cleanIds);
  if (error) throw error;
}

export async function clearAllCloudData() {
  if (!isSupabaseConfigured || !supabase) return;
  const [r1, r2] = await Promise.all([
    supabase.from(ITEMS_TABLE).delete().neq("id", ""),
    supabase.from(HISTORY_TABLE).delete().neq("id", ""),
  ]);
  if (r1.error || r2.error) throw r1.error || r2.error;
}

export function subscribeExpiryChanges(onChange) {
  if (!isSupabaseConfigured || !supabase) return () => {};

  const channel = supabase
    .channel("expiry-realtime-sync")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: ITEMS_TABLE },
      () => onChange("items")
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: HISTORY_TABLE },
      () => onChange("history")
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}