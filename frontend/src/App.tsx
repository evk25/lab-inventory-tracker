import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import type { BootstrapData, JournalEntry } from "./types";
import { KioskView } from "./components/KioskView";

const PortalView = lazy(() =>
  import("./components/PortalView").then((m) => ({ default: m.PortalView }))
);

const KIOSK_CACHE_KEY = "lab_inventory_kiosk_cache_v1";

function readKioskCache(): BootstrapData | null {
  try {
    const raw = window.localStorage.getItem(KIOSK_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BootstrapData;
    if (parsed && Array.isArray(parsed.items) && Array.isArray(parsed.projects)) {
      return parsed;
    }
  } catch {
    // Ignore storage access or parse errors on stripped browsers
  }
  return null;
}

function writeKioskCache(payload: BootstrapData): void {
  try {
    // Omit journal in kiosk cache to keep localStorage fast and tiny
    const compact: BootstrapData = { ...payload, journal: [] };
    window.localStorage.setItem(KIOSK_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore quota / private-mode storage errors
  }
}

function detectMode(): "kiosk" | "portal" {
  return window.location.pathname.startsWith("/kiosk") ? "kiosk" : "portal";
}

function getWikiSource(): string {
  const params = new URLSearchParams(window.location.search);
  const discordName = params.get("discord_user");
  return discordName ? `Wiki (${discordName})` : "Wiki (not connected)";
}

export function App() {
  const [mode, setMode] = useState<"kiosk" | "portal">(detectMode);
  const [wikiSource] = useState<string>(getWikiSource);
  const [data, setData] = useState<BootstrapData | null>(() =>
    detectMode() === "kiosk" ? readKioskCache() : null
  );
  const dataRef = useRef<BootstrapData | null>(data);
  dataRef.current = data;
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    message: string;
    undo?: () => void;
  } | null>(null);

  useEffect(() => {
    const onPop = () => setMode(detectMode());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    const endpoint = mode === "kiosk" ? "/api/bootstrap?view=kiosk" : "/api/bootstrap";
    let cancelled = false;
    fetch(endpoint)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((payload: BootstrapData) => {
        if (cancelled) return;
        setData(payload);
        setLastSyncedAt(new Date().toISOString());
        setError(null);
        if (mode === "kiosk") {
          window.setTimeout(() => writeKioskCache(payload), 0);
        }
      })
      .catch((err) => {
        if (!cancelled && !dataRef.current) {
          setError(String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const handleNotify = useCallback((message: string) => {
    setToast({ message });
  }, []);

  const switchMode = useCallback((next: "kiosk" | "portal") => {
    const nextPath = next === "kiosk" ? "/kiosk/" : "/portal/";
    window.history.pushState({}, "", nextPath);
    setMode(next);
  }, []);

  const handleAllocate = useCallback(
    (itemId: string, projectId: string, delta: number, source: string) => {
      const current = dataRef.current;
      if (!current || delta === 0) return;
      const item = current.items.find((i) => i.id === itemId);
      const proj = current.projects.find((p) => p.id === projectId);
      if (!item || !proj) return;

      const existingAlloc =
        current.allocations.find(
          (a) => a.item_id === itemId && a.project_id === projectId
        )?.quantity ?? 0;

      const actualDelta =
        delta > 0 ? Math.min(delta, item.quantity) : -Math.min(Math.abs(delta), existingAlloc);
      if (actualDelta === 0) {
        setToast({
          message: delta > 0 ? "Item Out of Stock" : `None left in ${proj.name}`,
        });
        return;
      }

      const newStock = item.quantity - actualDelta;
      const newAlloc = existingAlloc + actualDelta;
      const action = actualDelta > 0 ? "CHECK_OUT" : "CHECK_IN";
      const moveQty = Math.abs(actualDelta);

      const optimisticEntry: JournalEntry = {
        id: Date.now(),
        item_id: itemId,
        item_name: item.name,
        action,
        source,
        from_location:
          actualDelta > 0
            ? `Home Bin (${item.home_location_label || "Unassigned"})`
            : `Project: ${proj.name}`,
        to_location:
          actualDelta > 0
            ? `Project: ${proj.name}`
            : `Home Bin (${item.home_location_label || "Unassigned"})`,
        quantity: moveQty,
        created_at: new Date().toISOString().replace("T", " ").slice(0, 19),
      };

      setData((prev) => {
        if (!prev) return prev;
        const filteredAllocs = prev.allocations.filter(
          (a) => !(a.item_id === itemId && a.project_id === projectId)
        );
        const nextAllocs =
          newAlloc > 0
            ? [...filteredAllocs, { item_id: itemId, project_id: projectId, quantity: newAlloc }]
            : filteredAllocs;
        let nextFrequency = prev.frequency;
        if (actualDelta > 0) {
          const nowStr = new Date().toISOString().replace("T", " ").slice(0, 19);
          const existingFreq = prev.frequency.find((f) => f.item_id === itemId);
          const updatedFreq = existingFreq
            ? {
                ...existingFreq,
                checkout_count: existingFreq.checkout_count + 1,
                units_moved: existingFreq.units_moved + moveQty,
                last_used_at: nowStr,
              }
            : {
                item_id: itemId,
                checkout_count: 1,
                units_moved: moveQty,
                is_pinned: false,
                last_used_at: nowStr,
              };
          nextFrequency = [
            ...prev.frequency.filter((f) => f.item_id !== itemId),
            updatedFreq,
          ];
        }
        return {
          ...prev,
          items: prev.items.map((i) => (i.id === itemId ? { ...i, quantity: newStock } : i)),
          allocations: nextAllocs,
          journal: prev.journal.length > 0 ? [optimisticEntry, ...prev.journal] : prev.journal,
          frequency: nextFrequency,
        };
      });

      setToast({
        message:
          actualDelta > 0
            ? `Moved ${moveQty} × "${item.name}" to ${proj.name}`
            : `Returned ${moveQty} × "${item.name}" to Home Bin`,
        undo: () => handleAllocate(itemId, projectId, -actualDelta, source),
      });

      fetch(`/api/items/${itemId}/allocate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, delta: actualDelta, source }),
      }).catch((err) => console.error("Allocate sync error:", err));
    },
    []
  );

  const handleUnconsume = useCallback(
    (itemId: string, projectId: string, quantity: number, source: string) => {
      const current = dataRef.current;
      if (!current || quantity <= 0) return;
      const item = current.items.find((i) => i.id === itemId);
      const proj = current.projects.find((p) => p.id === projectId);
      if (!item || !proj) return;

      const optimisticEntry: JournalEntry = {
        id: Date.now(),
        item_id: itemId,
        item_name: item.name,
        action: "RESTORED",
        source,
        from_location: "Consumed / Destroyed",
        to_location: `Project: ${proj.name}`,
        quantity,
        created_at: new Date().toISOString().replace("T", " ").slice(0, 19),
      };

      setData((prev) => {
        if (!prev) return prev;
        const existing =
          prev.allocations.find((a) => a.item_id === itemId && a.project_id === projectId)
            ?.quantity ?? 0;
        const filtered = prev.allocations.filter(
          (a) => !(a.item_id === itemId && a.project_id === projectId)
        );
        return {
          ...prev,
          allocations: [...filtered, { item_id: itemId, project_id: projectId, quantity: existing + quantity }],
          journal: prev.journal.length > 0 ? [optimisticEntry, ...prev.journal] : prev.journal,
        };
      });

      setToast({ message: `Restored ${quantity} × "${item.name}" to ${proj.name}` });

      fetch(`/api/items/${itemId}/unconsume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, quantity, source }),
      }).catch((err) => console.error("Unconsume sync error:", err));
    },
    []
  );

  const handleConsume = useCallback(
    (itemId: string, projectId: string, quantity: number, source: string) => {
      const current = dataRef.current;
      if (!current || quantity <= 0) return;
      const item = current.items.find((i) => i.id === itemId);
      const proj = current.projects.find((p) => p.id === projectId);
      const existingAlloc =
        current.allocations.find((a) => a.item_id === itemId && a.project_id === projectId)
          ?.quantity ?? 0;
      if (!item || !proj || existingAlloc <= 0) return;

      const consumeQty = Math.min(quantity, existingAlloc);
      const newAlloc = existingAlloc - consumeQty;

      const optimisticEntry: JournalEntry = {
        id: Date.now(),
        item_id: itemId,
        item_name: item.name,
        action: "CONSUMED",
        source,
        from_location: `Project: ${proj.name}`,
        to_location: "Consumed / Destroyed",
        quantity: consumeQty,
        created_at: new Date().toISOString().replace("T", " ").slice(0, 19),
      };

      setData((prev) => {
        if (!prev) return prev;
        const filtered = prev.allocations.filter(
          (a) => !(a.item_id === itemId && a.project_id === projectId)
        );
        const nextAllocs =
          newAlloc > 0
            ? [...filtered, { item_id: itemId, project_id: projectId, quantity: newAlloc }]
            : filtered;
        const nowStr = new Date().toISOString().replace("T", " ").slice(0, 19);
        const existingFreq = prev.frequency.find((f) => f.item_id === itemId);
        const updatedFreq = existingFreq
          ? {
              ...existingFreq,
              checkout_count: existingFreq.checkout_count + 1,
              units_moved: existingFreq.units_moved + consumeQty,
              last_used_at: nowStr,
            }
          : {
              item_id: itemId,
              checkout_count: 1,
              units_moved: consumeQty,
              is_pinned: false,
              last_used_at: nowStr,
            };
        return {
          ...prev,
          allocations: nextAllocs,
          journal: prev.journal.length > 0 ? [optimisticEntry, ...prev.journal] : prev.journal,
          frequency: [...prev.frequency.filter((f) => f.item_id !== itemId), updatedFreq],
        };
      });

      setToast({
        message: `Removed ${consumeQty} × "${item.name}" from inventory (${proj.name})`,
        undo: () => handleUnconsume(itemId, projectId, consumeQty, source),
      });

      fetch(`/api/items/${itemId}/consume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, quantity: consumeQty, source }),
      }).catch((err) => console.error("Consume sync error:", err));
    },
    [handleUnconsume]
  );

  const handleUpdateProject = async (
    projectId: string,
    payload: { name?: string; description?: string; owner?: string; members?: string; is_incomplete?: boolean }
  ) => {
    const res = await fetch(`/api/projects/${projectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return;
    const { project } = await res.json();
    setData((prev) =>
      prev
        ? { ...prev, projects: prev.projects.map((p) => (p.id === projectId ? project : p)) }
        : prev
    );
    setToast({ message: `Updated "${project.name}" metadata` });
  };

  const handleUpdateItem = async (
    itemId: string,
    payload: {
      name: string;
      category: string;
      tags: string[];
      description: string;
      specs: string;
      material: string;
      quantity: number;
      min_quantity: number;
      home_bin_tag_id: string | null;
      home_location_label: string;
      purchased_at: string;
      added_by: string;
      purchase_url: string;
      cad_url: string;
      slicer_url: string;
      is_restock: boolean;
    }
  ) => {
    const res = await fetch(`/api/items/${itemId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, source: wikiSource }),
    });
    if (!res.ok) return;
    const { item, journal_entry } = await res.json();
    setData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((i) => (i.id === itemId ? item : i)),
            journal: journal_entry ? [journal_entry, ...prev.journal] : prev.journal,
          }
        : prev
    );
    setToast({ message: `Updated "${item.name}"` });
  };

  const handleCreateItem = async (payload: {
    name: string;
    category: string;
    tags: string[];
    description: string;
    specs: string;
    material: string;
    quantity: number;
    home_bin_tag_id: string | null;
    home_location_label: string;
    purchased_at: string;
    added_by: string;
    purchase_url: string;
    source: string;
  }) => {
    const res = await fetch("/api/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return;
    const { item, journal_entry } = await res.json();
    setData((prev) =>
      prev
        ? {
            ...prev,
            items: [item, ...prev.items],
            journal: [journal_entry, ...prev.journal],
          }
        : prev
    );
    setToast({ message: `Added "${item.name}" to Home Bin` });
  };

  const handleCreateProject = useCallback(
    async (name: string, options?: { is_incomplete?: boolean }) => {
      const isIncomplete = Boolean(options?.is_incomplete);
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, is_incomplete: isIncomplete }),
      });
      if (!res.ok) return;
      const { project } = await res.json();
      setData((prev) => (prev ? { ...prev, projects: [...prev.projects, project] } : prev));
      setToast({
        message: isIncomplete
          ? `Quick-created "${project.name}" (incomplete — fill in details on Wiki Portal)`
          : `Created project bucket "${project.name}"`,
      });
    },
    []
  );

  const handleDeleteProject = async (projectId: string, mode: "return" | "consume") => {
    const projName = data?.projects.find((p) => p.id === projectId)?.name ?? "Project";
    const params = new URLSearchParams({ mode, source: wikiSource });
    const res = await fetch(`/api/projects/${projectId}?${params.toString()}`, {
      method: "DELETE",
    });
    if (!res.ok) return;
    const { updated_items, journal_entries } = await res.json();
    const updatedMap = new Map<string, (typeof updated_items)[number]>();
    updated_items.forEach((it: (typeof updated_items)[number]) => updatedMap.set(it.id, it));

    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        projects: prev.projects.filter((p) => p.id !== projectId),
        allocations: prev.allocations.filter((a) => a.project_id !== projectId),
        items: prev.items.map((i) => updatedMap.get(i.id) ?? i),
        journal: [...journal_entries, ...prev.journal],
      };
    });

    setToast({
      message:
        mode === "consume"
          ? `Deleted "${projName}" (items marked consumed / removed from spare tracking)`
          : `Deleted "${projName}" and returned items to Home Bins`,
    });
  };

  const handleCreateBinTag = async (shelfId: string, label: string, xPct: number, yPct: number) => {
    const res = await fetch(`/api/shelves/${shelfId}/bins`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, x_pct: xPct, y_pct: yPct }),
    });
    if (!res.ok) return;
    const { bin_tag } = await res.json();
    setData((prev) => (prev ? { ...prev, bin_tags: [...prev.bin_tags, bin_tag] } : prev));
    setToast({ message: `Tagged bin "${bin_tag.label}"` });
  };

  const handleCreateStorageUnit = async (payload: {
    name: string;
    unit_type: string;
    map_x: number;
    map_y: number;
    image_data_url: string | null;
  }) => {
    const res = await fetch("/api/storage-units", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return;
    const { storage_unit, shelf } = await res.json();
    setData((prev) =>
      prev
        ? {
            ...prev,
            storage_units: [...prev.storage_units, storage_unit],
            shelves: [...prev.shelves, shelf],
          }
        : prev
    );
    setToast({ message: `Added "${storage_unit.name}" to Lab Floorplan` });
  };

  const handleTogglePinFrequent = async (itemId: string, isPinned: boolean) => {
    const itemName = data?.items.find((i) => i.id === itemId)?.name ?? "Item";
    const res = await fetch(`/api/frequency/${itemId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_pinned: isPinned }),
    });
    if (!res.ok) return;
    const { frequency } = await res.json();
    setData((prev) => {
      if (!prev) return prev;
      const others = prev.frequency.filter((f) => f.item_id !== itemId);
      const next =
        frequency.is_pinned || frequency.checkout_count > 0 ? [...others, frequency] : others;
      return { ...prev, frequency: next };
    });
    setToast({
      message: isPinned ? `Pinned "${itemName}" to Freq.` : `Unpinned "${itemName}" from Freq.`,
    });
  };

  if (error) {
    return (
      <div style={{ padding: 32, color: "var(--danger)" }}>
        Failed to load inventory: {error}
      </div>
    );
  }

  if (!data) {
    return <div style={{ padding: 32, color: "var(--muted)" }}>Loading Lab Inventory...</div>;
  }

  return (
    <>
      {mode === "kiosk" ? (
        <KioskView
          data={data}
          lastSyncedAt={lastSyncedAt}
          onAllocate={handleAllocate}
          onConsume={handleConsume}
          onCreateProject={handleCreateProject}
          onNotify={handleNotify}
        />
      ) : (
        <Suspense fallback={<div style={{ padding: 32, color: "var(--muted)" }}>Loading Portal...</div>}>
          <PortalView
            data={data}
            wikiSource={wikiSource}
            onAllocate={handleAllocate}
            onConsume={handleConsume}
            onUpdateItem={handleUpdateItem}
            onCreateItem={handleCreateItem}
            onCreateBinTag={handleCreateBinTag}
            onCreateStorageUnit={handleCreateStorageUnit}
            onCreateProject={handleCreateProject}
            onUpdateProject={handleUpdateProject}
            onDeleteProject={handleDeleteProject}
            onTogglePinFrequent={handleTogglePinFrequent}
            onNotify={handleNotify}
            onSwitchMode={switchMode}
          />
        </Suspense>
      )}

      {toast && (
        <div className="toast">
          <span>{toast.message}</span>
          {toast.undo && (
            <button
              className="btn btn-sm"
              onClick={() => {
                toast.undo?.();
                setToast(null);
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </>
  );
}
