import { useEffect, useMemo, useRef, useState } from "react";
import type {
  BinTag,
  BootstrapData,
  Item,
  ItemFrequency,
  ProjectBucket,
  Shelf,
  StorageUnit,
} from "../types";
import { ShelfPhotoModal } from "./ShelfPhotoModal";
import { TagFilterBar } from "./TagFilterBar";

interface Props {
  variant: "kiosk" | "wiki";
  sourceLabel: string;
  data: BootstrapData;
  kioskTab?: "checkout" | "checkin";
  onKioskTabChange?: (tab: "checkout" | "checkin") => void;
  onAllocate: (itemId: string, projectId: string, delta: number, source: string) => void;
  onConsume: (itemId: string, projectId: string, quantity: number, source: string) => void;
  onCreateProject: (name: string, options?: { is_incomplete?: boolean }) => void;
  onNotify?: (message: string) => void;
}

export function PartTransferWorkspace({
  variant,
  sourceLabel,
  data,
  kioskTab: controlledTab,
  onKioskTabChange,
  onAllocate,
  onConsume,
  onCreateProject,
  onNotify,
}: Props) {
  const isKiosk = variant === "kiosk";
  const [internalTab, setInternalTab] = useState<"checkout" | "checkin">("checkout");
  const kioskTab = controlledTab ?? internalTab;
  const setKioskTab = onKioskTabChange ?? setInternalTab;
  const [checkInProjId, setCheckInProjId] = useState<string>(data.projects[0]?.id ?? "");

  const [query, setQuery] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<"all" | "any">("all");
  const [freqOnly, setFreqOnly] = useState(false);
  const [stockFilter, setStockFilter] = useState<"all" | "in_stock" | "out">("all");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedQty, setSelectedQty] = useState<number>(1);
  const [checkInSelectedItemId, setCheckInSelectedItemId] = useState<string | null>(null);
  const [checkInSelectedQty, setCheckInSelectedQty] = useState<number>(1);
  const dragItemIdRef = useRef<string | null>(null);
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null);
  const [touchGhost, setTouchGhost] = useState<{
    x: number;
    y: number;
    name: string;
    qty: number;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [flashedBucketId, setFlashedBucketId] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const touchDragRef = useRef<{
    itemId: string;
    name: string;
    qty: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => {
    const onGlobalTouchMove = (e: TouchEvent) => {
      const state = touchDragRef.current;
      if (!state) return;
      if (state.active) {
        if (e.cancelable) e.preventDefault();
        return;
      }
      const t = e.touches[0];
      if (!t) return;
      const dx = Math.abs(t.clientX - state.startX);
      const dy = Math.abs(t.clientY - state.startY);
      if (dx > 12 && dx > dy) {
        if (e.cancelable) e.preventDefault();
      }
    };
    window.addEventListener("touchmove", onGlobalTouchMove, { passive: false });
    return () => {
      window.removeEventListener("touchmove", onGlobalTouchMove);
      clearLongPressTimer();
    };
  }, []);
  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);
  const [photoItem, setPhotoItem] = useState<Item | null>(null);
  const [newProjName, setNewProjName] = useState("");
  const [showNewProj, setShowNewProj] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const freqMap = useMemo(() => {
    const m = new Map<string, ItemFrequency>();
    (data.frequency ?? []).forEach((f) => m.set(f.item_id, f));
    return m;
  }, [data.frequency]);

  const platformTagSet = useMemo(() => {
    const platGroup = (data.tag_schema?.groups ?? []).find((g) => g.id === "platform");
    return new Set((platGroup?.tags ?? []).map((t) => t.toLowerCase()));
  }, [data.tag_schema]);

  const handleToggleTag = (tag: string) => {
    const key = tag.toLowerCase();
    setSelectedTags((prev) =>
      prev.some((t) => t.toLowerCase() === key)
        ? prev.filter((t) => t.toLowerCase() !== key)
        : [...prev, tag]
    );
  };

  const projectMap = useMemo(() => {
    const m = new Map<string, ProjectBucket>();
    data.projects.forEach((p) => m.set(p.id, p));
    return m;
  }, [data.projects]);

  const itemMap = useMemo(() => {
    const m = new Map<string, Item>();
    data.items.forEach((i) => m.set(i.id, i));
    return m;
  }, [data.items]);

  const binUnitMap = useMemo(() => {
    const shelfById = new Map<string, Shelf>();
    data.shelves.forEach((s) => shelfById.set(s.id, s));
    const unitById = new Map<string, StorageUnit>();
    data.storage_units.forEach((u) => unitById.set(u.id, u));
    const binById = new Map<string, BinTag>();
    data.bin_tags.forEach((b) => binById.set(b.id, b));
    return { shelfById, unitById, binById };
  }, [data.shelves, data.storage_units, data.bin_tags]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const selLower = selectedTags.map((t) => t.toLowerCase());
    const matched = data.items.filter((item) => {
      if (freqOnly) {
        const f = freqMap.get(item.id);
        if (!f || (!f.is_pinned && f.checkout_count <= 0)) return false;
      }
      if (selLower.length > 0) {
        const itemTagsLower = new Set((item.tags ?? []).map((t) => t.toLowerCase()));
        if (item.category) itemTagsLower.add(item.category.toLowerCase());
        const ok =
          tagMatchMode === "all"
            ? selLower.every((t) => itemTagsLower.has(t))
            : selLower.some((t) => itemTagsLower.has(t));
        if (!ok) return false;
      }
      if (stockFilter === "in_stock" && item.quantity <= 0) return false;
      if (stockFilter === "out" && item.quantity > 0) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
        (item.description || "").toLowerCase().includes(q) ||
        item.home_location_label.toLowerCase().includes(q) ||
        item.material.toLowerCase().includes(q) ||
        item.specs.toLowerCase().includes(q)
      );
    });
    if (freqOnly) {
      return [...matched].sort((a, b) => {
        const fa = freqMap.get(a.id);
        const fb = freqMap.get(b.id);
        const pinDiff = Number(Boolean(fb?.is_pinned)) - Number(Boolean(fa?.is_pinned));
        if (pinDiff !== 0) return pinDiff;
        const unitDiff = (fb?.units_moved ?? 0) - (fa?.units_moved ?? 0);
        if (unitDiff !== 0) return unitDiff;
        const cntDiff = (fb?.checkout_count ?? 0) - (fa?.checkout_count ?? 0);
        if (cntDiff !== 0) return cntDiff;
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
      });
    }
    return matched;
  }, [data.items, query, selectedTags, tagMatchMode, freqOnly, freqMap, stockFilter]);

  const selectedItem = useMemo(
    () => data.items.find((i) => i.id === selectedItemId) ?? null,
    [data.items, selectedItemId]
  );

  const triggerBucketFlash = (projectId: string) => {
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    setFlashedBucketId(null);
    requestAnimationFrame(() => {
      setFlashedBucketId(projectId);
      flashTimerRef.current = window.setTimeout(() => setFlashedBucketId(null), 550);
    });
  };

  const handleSelectItemTap = (item: Item) => {
    if (item.quantity <= 0) {
      onNotify?.("Item Out of Stock");
      return;
    }
    if (selectedItemId === item.id) {
      if (selectedQty >= item.quantity) {
        onNotify?.("Item Out of Stock");
        return;
      }
      setSelectedQty((q) => Math.min(q + 1, item.quantity));
    } else {
      setSelectedItemId(item.id);
      setSelectedQty(1);
    }
  };

  const handleAdjustSelectedQty = (item: Item, delta: number) => {
    if (delta > 0) {
      if (selectedQty >= item.quantity) {
        onNotify?.("Item Out of Stock");
        return;
      }
      setSelectedQty((q) => Math.min(q + 1, item.quantity));
    } else {
      if (selectedQty <= 1) {
        setSelectedItemId(null);
        setSelectedQty(1);
      } else {
        setSelectedQty((q) => q - 1);
      }
    }
  };

  const handleDropOnProject = (projectId: string, dataTransferId?: string) => {
    const id = dataTransferId || dragItemIdRef.current;
    if (id) {
      const draggedItem = itemMap.get(id);
      const qtyToMove = id === selectedItemId ? selectedQty : 1;
      onAllocate(id, projectId, qtyToMove, sourceLabel);
      if (draggedItem && draggedItem.quantity > 0) {
        triggerBucketFlash(projectId);
      }
      if (id === selectedItemId) {
        setSelectedItemId(null);
        setSelectedQty(1);
      }
    }
    dragItemIdRef.current = null;
    setDropTarget(null);
  };

  const getUnitName = (item: Item) => {
    if (!item.home_bin_tag_id) return "";
    const bin = binUnitMap.binById.get(item.home_bin_tag_id);
    const shelf = bin ? binUnitMap.shelfById.get(bin.shelf_id) : undefined;
    const unit = shelf ? binUnitMap.unitById.get(shelf.storage_unit_id) : undefined;
    return unit ? unit.name.split(":")[0] : "";
  };

  const compareAllocByName = (a: { item_id: string }, b: { item_id: string }) =>
    (itemMap.get(a.item_id)?.name ?? "").localeCompare(
      itemMap.get(b.item_id)?.name ?? "",
      undefined,
      { sensitivity: "base", numeric: true }
    );

  const handleSelectCheckInTap = (itemId: string, maxQty: number) => {
    if (checkInSelectedItemId === itemId) {
      if (checkInSelectedQty >= maxQty) {
        onNotify?.("No Spares Remaining");
        return;
      }
      setCheckInSelectedQty((q) => Math.min(q + 1, maxQty));
    } else {
      setCheckInSelectedItemId(itemId);
      setCheckInSelectedQty(1);
    }
  };

  const handleAdjustCheckInQty = (maxQty: number, delta: number) => {
    if (delta > 0) {
      if (checkInSelectedQty >= maxQty) {
        onNotify?.("No Spares Remaining");
        return;
      }
      setCheckInSelectedQty((q) => Math.min(q + 1, maxQty));
    } else {
      if (checkInSelectedQty <= 1) {
        setCheckInSelectedItemId(null);
        setCheckInSelectedQty(1);
      } else {
        setCheckInSelectedQty((q) => q - 1);
      }
    }
  };

  const activeCheckInProj =
    projectMap.get(checkInProjId) ?? data.projects[0] ?? null;
  const checkInAllocs = activeCheckInProj
    ? data.allocations
        .filter((a) => a.project_id === activeCheckInProj.id && a.quantity > 0)
        .sort(compareAllocByName)
    : [];

  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
      {isKiosk && !controlledTab && (
        <div className="portal-tabs" style={{ padding: "0 12px" }}>
          <button
            className={`tab-btn ${kioskTab === "checkout" ? "active" : ""}`}
            onClick={() => setKioskTab("checkout")}
          >
            Lab Inventory
          </button>
          <button
            className={`tab-btn ${kioskTab === "checkin" ? "active" : ""}`}
            onClick={() => setKioskTab("checkin")}
          >
            View Project Items
          </button>
        </div>
      )}

      {(!isKiosk || kioskTab === "checkout") && (
        <>
          <div className="kiosk-controls" style={isKiosk ? { padding: 0, gap: 0 } : undefined}>
            <div
              className="kiosk-search-row"
              style={isKiosk ? { padding: "6px 8px", borderBottom: "1px solid var(--border)" } : undefined}
            >
              <input
                ref={searchRef}
                className="input"
                placeholder="Search spare inventory by part, spec, material, or home bin..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  className="btn"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  Clear
                </button>
              )}
              <select
                className="input"
                style={{ width: "auto", minWidth: 130 }}
                value={stockFilter}
                onChange={(e) => setStockFilter(e.target.value as "all" | "in_stock" | "out")}
              >
                <option value="all">All Stock</option>
                <option value="in_stock">In Stock (&gt;0)</option>
                <option value="out">Out of Stock (0)</option>
              </select>
            </div>

            <TagFilterBar
              tagSchema={data.tag_schema}
              items={data.items}
              selectedTags={selectedTags}
              onToggleTag={handleToggleTag}
              onClearAll={() => {
                setSelectedTags([]);
                setFreqOnly(false);
              }}
              matchMode={tagMatchMode}
              onChangeMatchMode={setTagMatchMode}
              freqOnly={freqOnly}
              onToggleFreqOnly={() => setFreqOnly((v) => !v)}
              freqCount={data.frequency?.length ?? 0}
              variant={isKiosk ? "kiosk" : "portal"}
            />
          </div>

          <div className="kiosk-main" style={isKiosk ? { padding: 0, gap: 0 } : undefined}>
            {/* LEFT PANE: SPARE INVENTORY */}
            <div
              className="pane"
              style={
                isKiosk
                  ? { borderRadius: 0, border: "none", borderRight: "1px solid var(--border)" }
                  : undefined
              }
            >
              <div className="pane-header" style={isKiosk ? { minHeight: 38 } : undefined}>
                <span>
                  {isKiosk
                    ? `${freqOnly ? "★ Freq. " : ""}Results (${filteredItems.length} ${
                        filteredItems.length === 1 ? "item" : "items"
                      })`
                    : `${freqOnly ? "★ Freq. " : ""}Spare Inventory (${filteredItems.length})`}
                </span>
                {selectedTags.length > 0 && (
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--primary)" }}>
                    {selectedTags.length} {selectedTags.length === 1 ? "tag" : "tags"} active
                  </span>
                )}
              </div>
              <div
                className="pane-scroll"
                style={
                  isKiosk
                    ? {
                        padding: 8,
                        gap: 8,
                        ...(touchGhost ? { overflowY: "hidden", touchAction: "none" } : {}),
                      }
                    : undefined
                }
              >
                {filteredItems.map((item) => {
                  const unitShort = getUnitName(item);
                  const isSelected = selectedItemId === item.id;

                  return (
                    <div
                      key={item.id}
                      className={`item-card ${isSelected ? "selected" : ""} ${
                        item.quantity <= 0 ? "out-of-stock" : ""
                      }`}
                      style={{
                        ...(isKiosk
                          ? {
                              minHeight: 54,
                              padding: 0,
                              gap: 0,
                              alignItems: "stretch",
                              overflow: "hidden",
                              flexShrink: 0,
                              touchAction: "pan-y",
                            }
                          : {}),
                        ...(draggingItemId === item.id ? { opacity: 0.45 } : {}),
                      }}
                      draggable={item.quantity > 0}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", item.id);
                        e.dataTransfer.effectAllowed = "move";
                        dragItemIdRef.current = item.id;
                        setDraggingItemId(item.id);
                        const qty = item.id === selectedItemId ? selectedQty : 1;
                        const ghost = document.createElement("div");
                        ghost.className = "drag-ghost-rect";
                        ghost.style.position = "fixed";
                        ghost.style.top = "-9999px";
                        ghost.style.left = "-9999px";
                        const nameSpan = document.createElement("span");
                        nameSpan.className = "drag-ghost-name";
                        nameSpan.textContent = item.name;
                        const qtySpan = document.createElement("span");
                        qtySpan.className = "drag-ghost-qty";
                        qtySpan.textContent = `×${qty}`;
                        ghost.appendChild(nameSpan);
                        ghost.appendChild(qtySpan);
                        document.body.appendChild(ghost);
                        e.dataTransfer.setDragImage(
                          ghost,
                          Math.round(ghost.offsetWidth / 2),
                          Math.round(ghost.offsetHeight / 2)
                        );
                        requestAnimationFrame(() => ghost.remove());
                      }}
                      onDragEnd={() => {
                        dragItemIdRef.current = null;
                        setDraggingItemId(null);
                        setDropTarget(null);
                      }}
                      onTouchStart={(e) => {
                        if (item.quantity <= 0) return;
                        if ((e.target as HTMLElement).closest("button")) return;
                        clearLongPressTimer();
                        const t = e.touches[0];
                        const qty = item.id === selectedItemId ? selectedQty : 1;
                        touchDragRef.current = {
                          itemId: item.id,
                          name: item.name,
                          qty,
                          startX: t.clientX,
                          startY: t.clientY,
                          active: false,
                        };
                        longPressTimerRef.current = window.setTimeout(() => {
                          longPressTimerRef.current = null;
                          const state = touchDragRef.current;
                          if (!state || state.active || state.itemId !== item.id) return;
                          state.active = true;
                          dragItemIdRef.current = state.itemId;
                          setDraggingItemId(state.itemId);
                          setTouchGhost({
                            x: state.startX,
                            y: state.startY,
                            name: state.name,
                            qty: state.qty,
                          });
                          navigator.vibrate?.(15);
                        }, 220);
                      }}
                      onTouchMove={(e) => {
                        const state = touchDragRef.current;
                        if (!state) return;
                        const t = e.touches[0];
                        const dx = Math.abs(t.clientX - state.startX);
                        const dy = Math.abs(t.clientY - state.startY);
                        if (!state.active) {
                          if (dy > 10 && dy >= dx) {
                            // User is scrolling vertically; cancel long-press pickup
                            clearLongPressTimer();
                            touchDragRef.current = null;
                            return;
                          }
                          if (dx > 16 && dx > dy) {
                            clearLongPressTimer();
                            state.active = true;
                            dragItemIdRef.current = state.itemId;
                            setDraggingItemId(state.itemId);
                          }
                        }
                        if (state.active) {
                          setTouchGhost({
                            x: t.clientX,
                            y: t.clientY,
                            name: state.name,
                            qty: state.qty,
                          });
                          const el = document.elementFromPoint(t.clientX, t.clientY);
                          const bucketEl = el?.closest("[data-bucket-id]") as HTMLElement | null;
                          setDropTarget(bucketEl?.dataset.bucketId ?? null);
                        }
                      }}
                      onTouchEnd={(e) => {
                        clearLongPressTimer();
                        const state = touchDragRef.current;
                        touchDragRef.current = null;
                        setTouchGhost(null);
                        setDraggingItemId(null);
                        if (!state || !state.active) return;
                        suppressNextClickRef.current = true;
                        window.setTimeout(() => {
                          suppressNextClickRef.current = false;
                        }, 80);
                        const t = e.changedTouches[0];
                        const el = document.elementFromPoint(t.clientX, t.clientY);
                        const bucketEl = el?.closest("[data-bucket-id]") as HTMLElement | null;
                        const targetProjId = bucketEl?.dataset.bucketId;
                        if (targetProjId) {
                          handleDropOnProject(targetProjId, state.itemId);
                        } else {
                          dragItemIdRef.current = null;
                          setDropTarget(null);
                        }
                      }}
                      onTouchCancel={() => {
                        clearLongPressTimer();
                        touchDragRef.current = null;
                        dragItemIdRef.current = null;
                        setTouchGhost(null);
                        setDraggingItemId(null);
                        setDropTarget(null);
                      }}
                      onContextMenu={(e) => {
                        if (isKiosk) e.preventDefault();
                      }}
                      onClick={() => {
                        if (suppressNextClickRef.current) return;
                        handleSelectItemTap(item);
                      }}
                    >
                      <div
                        style={
                          isKiosk
                            ? {
                                flex: 1,
                                minWidth: 0,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                                padding: "10px 10px 10px 12px",
                              }
                            : { display: "contents" }
                        }
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            className="item-title"
                            style={
                              isKiosk
                                ? {
                                    fontSize: 16,
                                    marginBottom: 0,
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 6,
                                  }
                                : undefined
                            }
                          >
                            {freqMap.get(item.id)?.is_pinned && (
                              <span
                                style={{ color: "#d97706", fontSize: 13 }}
                                title="Popular / Frequent item"
                              >
                                ★
                              </span>
                            )}
                            <span>{item.name}</span>
                          </div>
                          {!isKiosk && (
                            <div className="item-meta">
                              {(item.tags ?? []).slice(0, 3).map((tag) => (
                                <span
                                  key={tag}
                                  className={`badge ${
                                    platformTagSet.has(tag.toLowerCase()) ? "badge-platform" : ""
                                  }`}
                                >
                                  {tag}
                                </span>
                              ))}
                              <span className={`badge ${item.quantity === 0 ? "badge-low" : ""}`}>
                                Qty: {item.quantity}
                              </span>
                              <span className="badge badge-home">
                                Home: {unitShort ? `${unitShort} → ` : ""}
                                {item.home_location_label || "Unassigned"}
                              </span>
                            </div>
                          )}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          {isKiosk && (
                            <span
                              className={`badge ${item.quantity === 0 ? "badge-low" : ""}`}
                              style={{ fontSize: 12, padding: "4px 9px" }}
                            >
                              Qty: {item.quantity}
                            </span>
                          )}
                          <button
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPhotoItem(item);
                            }}
                          >
                            Details
                          </button>
                          {isSelected && (
                            <div
                              className="select-qty-stepper"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="select-qty-btn"
                                aria-label="Decrease selected quantity"
                                onClick={() => handleAdjustSelectedQty(item, -1)}
                              >
                                &minus;
                              </button>
                              <span className="select-qty-val">
                                {selectedQty} of {item.quantity}
                              </span>
                              <button
                                type="button"
                                className="select-qty-btn"
                                aria-label="Increase selected quantity"
                                aria-disabled={selectedQty >= item.quantity}
                                style={selectedQty >= item.quantity ? { opacity: 0.45 } : undefined}
                                onClick={() => handleAdjustSelectedQty(item, 1)}
                              >
                                +
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                      {isKiosk && (
                        <button
                          type="button"
                          className={`kiosk-row-drawer-btn ${isSelected ? "open" : ""}`}
                          aria-label={isSelected ? `Close quantity selector for ${item.name}` : `Open quantity selector for ${item.name}`}
                          aria-expanded={isSelected}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isSelected) {
                              setSelectedItemId(null);
                              setSelectedQty(1);
                            } else if (item.quantity <= 0) {
                              onNotify?.("Item Out of Stock");
                            } else {
                              setSelectedItemId(item.id);
                              setSelectedQty(1);
                            }
                          }}
                        >
                          {isSelected ? "×" : "+"}
                        </button>
                      )}
                    </div>
                  );
                })}
                {filteredItems.length === 0 && (
                  <div style={{ padding: 24, textAlign: "center", color: "var(--muted)" }}>
                    No matching parts found.
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT PANE: PROJECT BUCKETS */}
            <div
              className="pane"
              style={isKiosk ? { borderRadius: 0, border: "none" } : undefined}
            >
              <div
                className="pane-header"
                style={isKiosk ? { padding: "0 10px 0 12px", minHeight: 38 } : undefined}
              >
                <span>{isKiosk ? "Available Projects" : "Projects"}</span>
                {isKiosk ? (
                  <button
                    type="button"
                    className={`btn btn-sm ${showNewProj ? "" : "btn-primary"}`}
                    style={{
                      borderRadius: 999,
                      padding: "4px 10px",
                      fontSize: 12,
                      lineHeight: 1.2,
                    }}
                    onClick={() => setShowNewProj((v) => !v)}
                  >
                    {showNewProj ? "Cancel" : "+ Quick Create"}
                  </button>
                ) : (
                  <button className="btn btn-sm" onClick={() => setShowNewProj((v) => !v)}>
                    + Project
                  </button>
                )}
              </div>
              <div
                className="pane-scroll"
                style={
                  isKiosk
                    ? {
                        padding: 8,
                        gap: 8,
                        ...(touchGhost ? { overflowY: "hidden", touchAction: "none" } : {}),
                      }
                    : undefined
                }
              >
                {showNewProj && (
                  <form
                    className={isKiosk ? "kiosk-quick-create" : undefined}
                    style={!isKiosk ? { display: "flex", gap: 6 } : undefined}
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!newProjName.trim()) return;
                      onCreateProject(
                        newProjName.trim(),
                        isKiosk ? { is_incomplete: true } : undefined
                      );
                      setNewProjName("");
                      setShowNewProj(false);
                    }}
                  >
                    <div style={{ display: "flex", gap: 6, width: "100%" }}>
                      <input
                        className="input"
                        placeholder={isKiosk ? "Quick bucket name..." : "New project name..."}
                        value={newProjName}
                        onChange={(e) => setNewProjName(e.target.value)}
                        autoFocus
                      />
                      <button className="btn btn-primary btn-sm" type="submit" style={{ flexShrink: 0 }}>
                        {isKiosk ? "Create" : "Add"}
                      </button>
                    </div>
                    {isKiosk && (
                      <div className="kiosk-quick-create-hint">
                        Marked <strong>Incomplete</strong> — fill in owner &amp; details later on the Wiki Portal.
                      </div>
                    )}
                  </form>
                )}

                {data.projects.map((proj) => {
                  const bucketAllocs = data.allocations
                    .filter((a) => a.project_id === proj.id && a.quantity > 0)
                    .sort(compareAllocByName);
                  const totalUnits = bucketAllocs.reduce((sum, a) => sum + a.quantity, 0);
                  const isExpanded = expandedProjectId === proj.id;

                  return (
                    <div
                      key={proj.id}
                      data-bucket-id={proj.id}
                      className={`bucket-card ${isKiosk ? "kiosk-bucket-card" : ""} ${
                        isKiosk && selectedItem ? "ready-target" : ""
                      } ${dropTarget === proj.id ? "drop-active" : ""} ${
                        flashedBucketId === proj.id ? "just-updated" : ""
                      }`}
                      style={
                        isKiosk
                          ? ({
                              "--bucket-color": proj.color,
                              "--bucket-bg": /^#[0-9a-fA-F]{6}$/.test(proj.color)
                                ? `${proj.color}40`
                                : proj.color,
                              "--bucket-flash-bg": /^#[0-9a-fA-F]{6}$/.test(proj.color)
                                ? `${proj.color}80`
                                : proj.color,
                            } as React.CSSProperties)
                          : {
                              borderLeft: `5px solid ${proj.color}`,
                              padding: "12px",
                            }
                      }
                      onDragEnter={(e) => {
                        e.preventDefault();
                        setDropTarget(proj.id);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dropTarget !== proj.id) setDropTarget(proj.id);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                          setDropTarget(null);
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const dtId = e.dataTransfer.getData("text/plain");
                        handleDropOnProject(proj.id, dtId);
                      }}
                      onClick={() => {
                        if (selectedItem) {
                          onAllocate(selectedItem.id, proj.id, selectedQty, sourceLabel);
                          if (selectedItem.quantity > 0) {
                            triggerBucketFlash(proj.id);
                          }
                          setSelectedItemId(null);
                          setSelectedQty(1);
                        } else if (!isKiosk) {
                          setExpandedProjectId(isExpanded ? null : proj.id);
                        } else {
                          setCheckInProjId(proj.id);
                          setKioskTab("checkin");
                        }
                      }}
                    >
                      <div className="bucket-header">
                        <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                            {proj.name}
                          </span>
                          {proj.is_incomplete && (
                            <span
                              className="badge badge-project"
                              title="Quick-created on Kiosk — complete metadata on Wiki Portal"
                            >
                              Incomplete
                            </span>
                          )}
                        </span>
                        {isKiosk && selectedItem && (
                          <span
                            style={{
                              color: proj.color,
                              fontSize: 15,
                              fontWeight: 700,
                              flexShrink: 0,
                            }}
                          >
                            Select
                          </span>
                        )}
                        {!isKiosk && (
                          <span className="badge">
                            {bucketAllocs.length} parts ({totalUnits} units)
                          </span>
                        )}
                      </div>

                      {!isKiosk && proj.description && (
                        <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                          {proj.description}
                        </div>
                      )}

                      {!isKiosk && bucketAllocs.length > 0 && (
                        <div className="bucket-items">
                          {(isExpanded ? bucketAllocs : bucketAllocs.slice(0, 4)).map((alloc) => {
                            const item = itemMap.get(alloc.item_id);
                            if (!item) return null;
                            return (
                              <div
                                key={alloc.item_id}
                                className="bucket-item-row"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <span
                                  style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                    flex: 1,
                                  }}
                                >
                                  {item.name}
                                </span>
                                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                  <button
                                    className="btn btn-sm"
                                    onClick={() => onAllocate(item.id, proj.id, -1, sourceLabel)}
                                  >
                                    -
                                  </button>
                                  <span style={{ minWidth: 22, textAlign: "center", fontWeight: 700 }}>
                                    {alloc.quantity}
                                  </span>
                                  <button
                                    className="btn btn-sm"
                                    aria-disabled={item.quantity <= 0}
                                    style={item.quantity <= 0 ? { opacity: 0.45 } : undefined}
                                    onClick={() => onAllocate(item.id, proj.id, 1, sourceLabel)}
                                  >
                                    +
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                          {!isExpanded && bucketAllocs.length > 4 && (
                            <div style={{ fontSize: 11, color: "var(--primary)", fontWeight: 600 }}>
                              +{bucketAllocs.length - 4} more (tap to expand)
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}

      {isKiosk && kioskTab === "checkin" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 0, padding: 0, flex: 1, minHeight: 0 }}>
          <div className="kiosk-checkin-select-row">
            <label htmlFor="kiosk-checkin-bucket" className="kiosk-checkin-label">
              Select Project:
            </label>
            <select
              id="kiosk-checkin-bucket"
              className="input kiosk-checkin-select"
              style={
                activeCheckInProj
                  ? {
                      borderColor: activeCheckInProj.color,
                      borderLeftWidth: 6,
                    }
                  : undefined
              }
              value={activeCheckInProj?.id ?? ""}
              onChange={(e) => {
                setCheckInProjId(e.target.value);
                setCheckInSelectedItemId(null);
                setCheckInSelectedQty(1);
              }}
            >
              {data.projects.length === 0 ? (
                <option value="">No projects available</option>
              ) : (
                data.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.is_incomplete ? " (Incomplete)" : ""}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="pane" style={{ flex: 1, borderRadius: 0, border: "none" }}>
            <div className="pane-header kiosk-contents-header" style={{ gap: 10, flexWrap: "wrap" }}>
              <span>Contents</span>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, fontWeight: 500, color: "#475569" }}>
                  Tap an item to mark it as returned or discard it from inventory.
                </span>
                <span className="badge">
                  {checkInAllocs.length} unique {checkInAllocs.length === 1 ? "part" : "parts"}
                </span>
              </div>
            </div>
            <div className="pane-scroll" style={{ padding: 8, gap: 8 }}>
              {checkInAllocs.length === 0 ? (
                <div style={{ padding: 24, textAlign: "center", color: "var(--muted)" }}>
                  No items currently checked out to this project.
                </div>
              ) : (
                checkInAllocs.map((alloc) => {
                  const item = itemMap.get(alloc.item_id);
                  if (!item) return null;
                  const isCheckInSelected = checkInSelectedItemId === alloc.item_id;
                  const clampedQty = Math.min(checkInSelectedQty, alloc.quantity);
                  return (
                    <div
                      key={alloc.item_id}
                      className={`item-card ${isCheckInSelected ? "selected" : ""}`}
                      style={{
                        cursor: "pointer",
                        minHeight: 54,
                        padding: 0,
                        gap: 0,
                        alignItems: "stretch",
                        overflow: "hidden",
                        flexShrink: 0,
                      }}
                      onClick={() => handleSelectCheckInTap(alloc.item_id, alloc.quantity)}
                    >
                      <div
                        style={{
                          flex: 1,
                          minWidth: 0,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "10px 10px 10px 12px",
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="item-title" style={{ fontSize: 16, marginBottom: 0 }}>
                            {item.name}
                          </div>
                        </div>
                        <div
                          style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0, flexWrap: "wrap" }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span
                            className="badge badge-project"
                            style={{ fontSize: 12, padding: "4px 9px" }}
                          >
                            {alloc.quantity} Checked Out
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setPhotoItem(item)}
                          >
                            Details
                          </button>
                          {isCheckInSelected && (
                            <>
                              <div className="select-qty-stepper">
                                <button
                                  type="button"
                                  className="select-qty-btn"
                                  aria-label="Decrease selected quantity"
                                  onClick={() => handleAdjustCheckInQty(alloc.quantity, -1)}
                                >
                                  &minus;
                                </button>
                                <span className="select-qty-val">
                                  {clampedQty} of {alloc.quantity}
                                </span>
                                <button
                                  type="button"
                                  className="select-qty-btn"
                                  aria-label="Increase selected quantity"
                                  aria-disabled={clampedQty >= alloc.quantity}
                                  style={clampedQty >= alloc.quantity ? { opacity: 0.45 } : undefined}
                                  onClick={() => handleAdjustCheckInQty(alloc.quantity, 1)}
                                >
                                  +
                                </button>
                              </div>
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ color: "var(--primary)", borderColor: "#93c5fd" }}
                                onClick={() => {
                                  onAllocate(item.id, activeCheckInProj!.id, -clampedQty, sourceLabel);
                                  setCheckInSelectedItemId(null);
                                  setCheckInSelectedQty(1);
                                }}
                                title="Return selected units back to Spare Inventory"
                              >
                                Return
                              </button>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => {
                                  onAllocate(item.id, activeCheckInProj!.id, -alloc.quantity, sourceLabel);
                                  setCheckInSelectedItemId(null);
                                  setCheckInSelectedQty(1);
                                }}
                                title="Return all checked-out units of this item back to Spare Inventory"
                              >
                                Return All
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ color: "var(--danger)", borderColor: "#fecaca" }}
                                onClick={() => {
                                  onConsume(item.id, activeCheckInProj!.id, clampedQty, sourceLabel);
                                  setCheckInSelectedItemId(null);
                                  setCheckInSelectedQty(1);
                                }}
                                title="Discard selected units (stop tracking)"
                              >
                                Discard
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`kiosk-row-drawer-btn kiosk-row-drawer-edit ${
                          isCheckInSelected ? "open" : ""
                        }`}
                        aria-label={
                          isCheckInSelected
                            ? `Close editor for ${item.name}`
                            : `Edit checked-out quantity for ${item.name}`
                        }
                        aria-expanded={isCheckInSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isCheckInSelected) {
                            setCheckInSelectedItemId(null);
                            setCheckInSelectedQty(1);
                          } else {
                            setCheckInSelectedItemId(alloc.item_id);
                            setCheckInSelectedQty(1);
                          }
                        }}
                      >
                        {isCheckInSelected ? "×" : "Edit"}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {touchGhost && (
        <div
          className="drag-ghost-rect"
          style={{
            transform: `translate3d(${touchGhost.x}px, ${touchGhost.y}px, 0) translate(-50%, -50%)`,
          }}
        >
          <span className="drag-ghost-name">{touchGhost.name}</span>
          <span className="drag-ghost-qty">&times;{touchGhost.qty}</span>
        </div>
      )}

      {photoItem && (
        <ShelfPhotoModal
          item={itemMap.get(photoItem.id) ?? photoItem}
          binTags={data.bin_tags}
          shelves={data.shelves}
          storageUnits={data.storage_units}
          allocations={data.allocations}
          projects={data.projects}
          onClose={() => setPhotoItem(null)}
        />
      )}
    </div>
  );
}
