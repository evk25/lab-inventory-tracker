import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  BinTag,
  BootstrapData,
  Item,
  ItemFrequency,
  ProjectAllocation,
  ProjectBucket,
  Shelf,
  StorageUnit,
} from "../types";
import { TagFilterBar } from "./TagFilterBar";
import labLogoUrl from "../assets/lab-logo.svg";
import touchwizClickUrl from "../assets/touchwiz-click.wav";

const ShelfPhotoModal = lazy(() =>
  import("./ShelfPhotoModal").then((m) => ({ default: m.ShelfPhotoModal }))
);

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec((hex || "").trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

interface BucketRect {
  id: string;
  el: HTMLElement;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const BY_PROJECT_SPARE_ID = "__spare_inventory__";
const BY_PROJECT_CONSUMED_ID = "__consumed__";
const KIOSK_RENDER_CHUNK = 20;

let sharedAudioCtx: AudioContext | null = null;
let rawSfxBytesPromise: Promise<ArrayBuffer | null> | null = null;
let decodedSfxBuffer: AudioBuffer | null = null;
let decodingSfx = false;

function preloadTouchWizBytes(): Promise<ArrayBuffer | null> {
  if (!rawSfxBytesPromise) {
    rawSfxBytesPromise = fetch(touchwizClickUrl)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .catch(() => null);
  }
  return rawSfxBytesPromise;
}

function getOrCreateAudioCtx(): AudioContext | null {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

function ensureTouchWizDecoded(): void {
  if (decodedSfxBuffer || decodingSfx) return;
  const ctx = getOrCreateAudioCtx();
  if (!ctx) return;
  decodingSfx = true;
  preloadTouchWizBytes()
    .then((buf) => {
      if (!buf) {
        decodingSfx = false;
        return;
      }
      return ctx.decodeAudioData(buf.slice(0)).then((decoded) => {
        decodedSfxBuffer = decoded;
        decodingSfx = false;
      });
    })
    .catch(() => {
      decodingSfx = false;
    });
}

function fireBufferSource(ctx: AudioContext, buf: AudioBuffer): void {
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start(0);
}

function playTouchWizSfx(): void {
  try {
    const ctx = getOrCreateAudioCtx();
    if (ctx && decodedSfxBuffer) {
      const buf = decodedSfxBuffer;
      if (ctx.state === "suspended") {
        ctx
          .resume()
          .then(() => fireBufferSource(ctx, buf))
          .catch(() => {});
      } else {
        fireBufferSource(ctx, buf);
      }
      return;
    }
    // Kick off decode for subsequent taps, and use a fresh Audio instance as first-tap fallback
    ensureTouchWizDecoded();
    const fallback = new Audio(touchwizClickUrl);
    fallback.play().catch(() => {});
  } catch {
    // Ignore audio errors if blocked or unsupported
  }
}

interface KioskResultRowProps {
  item: Item;
  availableQty: number;
  qtyMode: "spare" | "project";
  isSelected: boolean;
  selectedQty: number;
  isPinned: boolean;
  onRowClick: (item: Item) => void;
  onDrawerToggle: (item: Item, isSelected: boolean) => void;
  onAdjustQty: (item: Item, delta: number) => void;
  onOpenDetails: (item: Item) => void;
  onMouseDragStart: (e: React.DragEvent<HTMLDivElement>, item: Item) => void;
  onMouseDragEnd: () => void;
  onRowTouchStart: (e: React.TouchEvent<HTMLDivElement>, item: Item) => void;
  onRowTouchMove: (e: React.TouchEvent<HTMLDivElement>) => void;
  onRowTouchEnd: (e: React.TouchEvent<HTMLDivElement>) => void;
  onRowTouchCancel: () => void;
}

const KioskResultRow = memo(function KioskResultRow({
  item,
  availableQty,
  qtyMode,
  isSelected,
  selectedQty,
  isPinned,
  onRowClick,
  onDrawerToggle,
  onAdjustQty,
  onOpenDetails,
  onMouseDragStart,
  onMouseDragEnd,
  onRowTouchStart,
  onRowTouchMove,
  onRowTouchEnd,
  onRowTouchCancel,
}: KioskResultRowProps) {
  const isOut = availableQty <= 0;
  return (
    <div
      data-item-id={item.id}
      className={`item-card kiosk-result-row ${isSelected ? "selected" : ""} ${
        isOut ? "out-of-stock" : ""
      }`}
      draggable={!isOut}
      onDragStart={(e) => onMouseDragStart(e, item)}
      onDragEnd={onMouseDragEnd}
      onTouchStart={(e) => onRowTouchStart(e, item)}
      onTouchMove={onRowTouchMove}
      onTouchEnd={onRowTouchEnd}
      onTouchCancel={onRowTouchCancel}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => onRowClick(item)}
    >
      <div className="kiosk-result-row-body">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="item-title kiosk-result-title">
            {isPinned && (
              <span style={{ color: "#d97706", fontSize: 13 }} title="Popular / Frequent item">
                ★
              </span>
            )}
            <span>{item.name}</span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {!isSelected && (
            <span
              className={`badge ${
                qtyMode === "project" ? "badge-project" : isOut ? "badge-low" : ""
              }`}
              style={{ fontSize: 12, padding: "4px 9px" }}
            >
              {qtyMode === "project" ? `Out: ${availableQty}` : `Qty: ${availableQty}`}
            </span>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDetails(item);
            }}
          >
            Details
          </button>
          {isSelected && (
            <div className="select-qty-stepper" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className={`select-qty-btn ${selectedQty <= 1 ? "is-disabled" : ""}`}
                aria-label="Decrease selected quantity"
                aria-disabled={selectedQty <= 1}
                onClick={() => onAdjustQty(item, -1)}
              >
                &minus;
              </button>
              <span className="select-qty-val">
                {selectedQty} of {availableQty}
              </span>
              <button
                type="button"
                className={`select-qty-btn ${selectedQty >= availableQty ? "is-disabled" : ""}`}
                aria-label="Increase selected quantity"
                aria-disabled={selectedQty >= availableQty}
                onClick={() => onAdjustQty(item, 1)}
              >
                +
              </button>
            </div>
          )}
        </div>
      </div>
      <button
        type="button"
        className={`kiosk-row-drawer-btn ${isSelected ? "open" : ""}`}
        aria-label={
          isSelected
            ? `Close quantity selector for ${item.name}`
            : `Open quantity selector for ${item.name}`
        }
        aria-expanded={isSelected}
        onClick={(e) => {
          e.stopPropagation();
          onDrawerToggle(item, isSelected);
        }}
      >
        {isSelected ? "×" : "+"}
      </button>
    </div>
  );
});

interface KioskProjectCardProps {
  proj: ProjectBucket;
  hasSelectedItem: boolean;
  isDropTarget: boolean;
  isFlashing: boolean;
  onProjectClick: (proj: ProjectBucket) => void;
  onProjectDragEnter: (projId: string) => void;
  onProjectDragOver: (e: React.DragEvent<HTMLDivElement>, projId: string) => void;
  onProjectDragLeave: (e: React.DragEvent<HTMLDivElement>) => void;
  onProjectDrop: (e: React.DragEvent<HTMLDivElement>, projId: string) => void;
}

const KioskProjectCard = memo(function KioskProjectCard({
  proj,
  hasSelectedItem,
  isDropTarget,
  isFlashing,
  onProjectClick,
  onProjectDragEnter,
  onProjectDragOver,
  onProjectDragLeave,
  onProjectDrop,
}: KioskProjectCardProps) {
  const bg25 = hexToRgba(proj.color, 0.25);
  const bg50 = hexToRgba(proj.color, 0.5);

  return (
    <div
      data-bucket-id={proj.id}
      className={`bucket-card kiosk-bucket-card ${hasSelectedItem ? "ready-target" : ""} ${
        isDropTarget ? "drop-active" : ""
      }`}
      style={{
        backgroundColor: isDropTarget || isFlashing ? bg50 : bg25,
        borderColor: hasSelectedItem || isFlashing ? proj.color : "transparent",
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        onProjectDragEnter(proj.id);
      }}
      onDragOver={(e) => onProjectDragOver(e, proj.id)}
      onDragLeave={onProjectDragLeave}
      onDrop={(e) => onProjectDrop(e, proj.id)}
      onClick={() => onProjectClick(proj)}
    >
      <div className="bucket-header">
        <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{proj.name}</span>
          {hasSelectedItem && (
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
          {proj.is_incomplete && (
            <span
              className="badge badge-project"
              title="Quick-created on Kiosk — complete metadata on Wiki Portal"
            >
              Incomplete
            </span>
          )}
        </span>
      </div>
    </div>
  );
});

interface Props {
  variant: "kiosk" | "wiki";
  sourceLabel: string;
  data: BootstrapData;
  lastSyncedAt?: string | null;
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
  lastSyncedAt,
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
  const deferredQuery = useDeferredValue(query);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagMatchMode, setTagMatchMode] = useState<"all" | "any">("any");
  const [freqOnly, setFreqOnly] = useState(false);
  const [stockFilter, setStockFilter] = useState<"all" | "in_stock" | "out">("all");
  const [returnMode, setReturnMode] = useState(false);
  const isByProjectMode = isKiosk && returnMode;
  const [visibleCount, setVisibleCount] = useState<number>(KIOSK_RENDER_CHUNK);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [selectedQty, setSelectedQty] = useState<number>(1);
  const [checkInSelectedItemId, setCheckInSelectedItemId] = useState<string | null>(null);
  const [checkInSelectedQty, setCheckInSelectedQty] = useState<number>(1);

  // Refs for zero-rerender touch drag on low-power tablets (Galaxy Tab 4)
  const dragItemIdRef = useRef<string | null>(null);
  const selectedItemIdRef = useRef<string | null>(selectedItemId);
  selectedItemIdRef.current = selectedItemId;
  const selectedQtyRef = useRef<number>(selectedQty);
  selectedQtyRef.current = selectedQty;
  const isByProjectModeRef = useRef<boolean>(isByProjectMode);
  isByProjectModeRef.current = isByProjectMode;

  const [mouseDropTarget, setMouseDropTarget] = useState<string | null>(null);
  const [flashedBucketId, setFlashedBucketId] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const ghostElRef = useRef<HTMLDivElement>(null);
  const ghostNameRef = useRef<HTMLSpanElement>(null);
  const ghostQtyRef = useRef<HTMLSpanElement>(null);
  const resultsScrollRef = useRef<HTMLDivElement>(null);
  const projectsScrollRef = useRef<HTMLDivElement>(null);
  const bucketRectsRef = useRef<BucketRect[]>([]);
  const activeTouchBucketElRef = useRef<HTMLElement | null>(null);
  const activeTouchBucketIdRef = useRef<string | null>(null);
  const activeSourceRowElRef = useRef<HTMLElement | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const pendingGhostPosRef = useRef<{ x: number; y: number } | null>(null);
  const touchDragRef = useRef<{
    itemId: string;
    name: string;
    qty: number;
    startX: number;
    startY: number;
    active: boolean;
    sourceEl: HTMLElement | null;
  } | null>(null);

  const [expandedProjectId, setExpandedProjectId] = useState<string | null>(null);
  const [photoItem, setPhotoItem] = useState<Item | null>(null);
  const [newProjName, setNewProjName] = useState("");
  const [showNewProj, setShowNewProj] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const setScrollLocked = useCallback((locked: boolean) => {
    const r = resultsScrollRef.current;
    const p = projectsScrollRef.current;
    if (r) {
      r.style.overflowY = locked ? "hidden" : "";
      r.style.touchAction = locked ? "none" : "";
    }
    if (p) {
      p.style.overflowY = locked ? "hidden" : "";
      p.style.touchAction = locked ? "none" : "";
    }
  }, []);

  const clearTouchDragVisuals = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    pendingGhostPosRef.current = null;
    if (ghostElRef.current) {
      ghostElRef.current.style.display = "none";
    }
    if (activeTouchBucketElRef.current) {
      activeTouchBucketElRef.current.classList.remove("drop-active");
      activeTouchBucketElRef.current = null;
    }
    activeTouchBucketIdRef.current = null;
    if (activeSourceRowElRef.current) {
      activeSourceRowElRef.current.classList.remove("is-dragging");
      activeSourceRowElRef.current = null;
    }
    bucketRectsRef.current = [];
    setScrollLocked(false);
  }, [setScrollLocked]);

  const updateTouchGhostPosition = useCallback((x: number, y: number) => {
    pendingGhostPosRef.current = { x, y };
    if (rafIdRef.current === null) {
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        const pos = pendingGhostPosRef.current;
        const el = ghostElRef.current;
        if (pos && el) {
          el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%)`;
        }
      });
    }

    // Fast O(N) arithmetic hit-test against cached project rects (zero layout thrashing)
    let matched: BucketRect | null = null;
    const rects = bucketRectsRef.current;
    for (let i = 0; i < rects.length; i++) {
      const b = rects[i];
      if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) {
        matched = b;
        break;
      }
    }

    const prevEl = activeTouchBucketElRef.current;
    const nextEl = matched ? matched.el : null;
    if (prevEl !== nextEl) {
      if (prevEl) prevEl.classList.remove("drop-active");
      if (nextEl) nextEl.classList.add("drop-active");
      activeTouchBucketElRef.current = nextEl;
      activeTouchBucketIdRef.current = matched ? matched.id : null;
    }
  }, []);

  const activateTouchDrag = useCallback(
    (x: number, y: number) => {
      const state = touchDragRef.current;
      if (!state || state.active) return;
      state.active = true;
      dragItemIdRef.current = state.itemId;

      // Snapshot project card hit boxes once at drag start
      const container = projectsScrollRef.current;
      if (container) {
        const nodes = container.querySelectorAll<HTMLElement>("[data-bucket-id]");
        const rects: BucketRect[] = [];
        nodes.forEach((node) => {
          const id = node.dataset.bucketId;
          if (!id) return;
          const r = node.getBoundingClientRect();
          rects.push({ id, el: node, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
        });
        bucketRectsRef.current = rects;
      }

      if (state.sourceEl) {
        state.sourceEl.classList.add("is-dragging");
        activeSourceRowElRef.current = state.sourceEl;
      }
      if (ghostNameRef.current) ghostNameRef.current.textContent = state.name;
      if (ghostQtyRef.current) ghostQtyRef.current.textContent = `×${state.qty}`;
      if (ghostElRef.current) {
        ghostElRef.current.style.display = "inline-flex";
        ghostElRef.current.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
      }
      setScrollLocked(true);
      updateTouchGhostPosition(x, y);
    },
    [setScrollLocked, updateTouchGhostPosition]
  );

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
      clearTouchDragVisuals();
    };
  }, [clearLongPressTimer, clearTouchDragVisuals]);

  const freqMap = useMemo(() => {
    const m = new Map<string, ItemFrequency>();
    (data.frequency ?? []).forEach((f) => m.set(f.item_id, f));
    return m;
  }, [data.frequency]);

  const platformTagSet = useMemo(() => {
    const platGroup = (data.tag_schema?.groups ?? []).find((g) => g.id === "platform");
    return new Set((platGroup?.tags ?? []).map((t) => t.toLowerCase()));
  }, [data.tag_schema]);

  const handleToggleTag = useCallback((tag: string) => {
    const key = tag.toLowerCase();
    setSelectedTags((prev) =>
      prev.some((t) => t.toLowerCase() === key)
        ? prev.filter((t) => t.toLowerCase() !== key)
        : [...prev, tag]
    );
  }, []);

  const handleClearTags = useCallback(() => {
    setSelectedTags([]);
    setFreqOnly(false);
  }, []);

  const handleToggleFreqOnly = useCallback(() => {
    setFreqOnly((v) => !v);
  }, []);

  const handleChangeFilterProjectId = useCallback((projectId: string) => {
    setCheckInProjId(projectId);
    setSelectedItemId(null);
    setSelectedQty(1);
  }, []);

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

  // Pre-build lowercase search text & tag sets once per items update (zero .toLowerCase() per keystroke)
  const searchIndex = useMemo(() => {
    const m = new Map<string, { haystack: string; tagsLower: Set<string> }>();
    for (const item of data.items) {
      const tagsLower = new Set<string>();
      for (const t of item.tags ?? []) tagsLower.add(t.toLowerCase());
      if (item.category) tagsLower.add(item.category.toLowerCase());
      const haystack = [
        item.name,
        item.category,
        ...(item.tags ?? []),
        item.description || "",
        item.home_location_label,
        item.material,
        item.specs,
      ]
        .join("\0")
        .toLowerCase();
      m.set(item.id, { haystack, tagsLower });
    }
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

  const activeFilterProject = useMemo(
    () => projectMap.get(checkInProjId) ?? data.projects[0] ?? null,
    [projectMap, checkInProjId, data.projects]
  );
  const activeFilterProjIdRef = useRef<string | null>(activeFilterProject?.id ?? null);
  activeFilterProjIdRef.current = activeFilterProject?.id ?? null;

  const activeProjectAllocMap = useMemo(() => {
    const m = new Map<string, number>();
    if (!activeFilterProject) return m;
    for (const a of data.allocations) {
      if (a.project_id === activeFilterProject.id && a.quantity > 0) {
        m.set(a.item_id, a.quantity);
      }
    }
    return m;
  }, [data.allocations, activeFilterProject]);
  const activeProjectAllocMapRef = useRef<Map<string, number>>(activeProjectAllocMap);
  activeProjectAllocMapRef.current = activeProjectAllocMap;

  const getAvailableQty = useCallback((item: Item) => {
    if (isByProjectModeRef.current) {
      return activeProjectAllocMapRef.current.get(item.id) ?? 0;
    }
    return item.quantity;
  }, []);

  const filteredItems = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const selLower = selectedTags.map((t) => t.toLowerCase());
    const matched = data.items.filter((item) => {
      if (isByProjectMode) {
        if ((activeProjectAllocMap.get(item.id) ?? 0) <= 0) return false;
      } else {
        if (stockFilter === "in_stock" && item.quantity <= 0) return false;
        if (stockFilter === "out" && item.quantity > 0) return false;
      }
      if (freqOnly) {
        const f = freqMap.get(item.id);
        if (!f || (!f.is_pinned && f.checkout_count <= 0)) return false;
      }
      const idx = searchIndex.get(item.id);
      if (selLower.length > 0 && idx) {
        const ok =
          tagMatchMode === "all"
            ? selLower.every((t) => idx.tagsLower.has(t))
            : selLower.some((t) => idx.tagsLower.has(t));
        if (!ok) return false;
      }
      if (!q) return true;
      return idx ? idx.haystack.includes(q) : item.name.toLowerCase().includes(q);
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
  }, [
    data.items,
    deferredQuery,
    selectedTags,
    tagMatchMode,
    freqOnly,
    freqMap,
    stockFilter,
    isByProjectMode,
    activeProjectAllocMap,
    searchIndex,
  ]);

  // Reset chunked render window only when active filters change (not on stock/allocation updates)
  useEffect(() => {
    if (!isKiosk) return;
    setVisibleCount(KIOSK_RENDER_CHUNK);
    if (resultsScrollRef.current) {
      resultsScrollRef.current.scrollTop = 0;
    }
  }, [isKiosk, deferredQuery, selectedTags, tagMatchMode, freqOnly, stockFilter, returnMode, checkInProjId]);

  const handleResultsScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (!isKiosk) return;
      const el = e.currentTarget;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) {
        setVisibleCount((prev) =>
          prev < filteredItems.length
            ? Math.min(prev + KIOSK_RENDER_CHUNK, filteredItems.length)
            : prev
        );
      }
    },
    [isKiosk, filteredItems.length]
  );

  const selectedItem = useMemo(
    () => (selectedItemId ? itemMap.get(selectedItemId) ?? null : null),
    [itemMap, selectedItemId]
  );

  // Instant 2-paint color swap (no CSS @keyframes — avoids software-WebRender CPU jank on Tab 4)
  const triggerBucketFlash = useCallback((projectId: string) => {
    playTouchWizSfx();
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    setFlashedBucketId(projectId);
    flashTimerRef.current = window.setTimeout(() => {
      setFlashedBucketId(null);
      flashTimerRef.current = null;
    }, 260);
  }, []);

  useEffect(() => {
    if (!isKiosk) return;
    preloadTouchWizBytes();
    const unlockAudio = () => {
      try {
        const ctx = getOrCreateAudioCtx();
        if (ctx && ctx.state === "suspended") {
          ctx.resume().catch(() => {});
        }
        ensureTouchWizDecoded();
        if (ctx && ctx.state === "running" && decodedSfxBuffer) {
          window.removeEventListener("touchstart", unlockAudio);
          window.removeEventListener("touchend", unlockAudio);
          window.removeEventListener("click", unlockAudio);
        }
      } catch {
        // Ignore
      }
    };
    window.addEventListener("touchstart", unlockAudio, { passive: true });
    window.addEventListener("touchend", unlockAudio, { passive: true });
    window.addEventListener("click", unlockAudio, { passive: true });
    return () => {
      window.removeEventListener("touchstart", unlockAudio);
      window.removeEventListener("touchend", unlockAudio);
      window.removeEventListener("click", unlockAudio);
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, [isKiosk]);

  const handleSelectItemTap = useCallback(
    (item: Item) => {
      if (suppressNextClickRef.current) return;
      const maxQty = getAvailableQty(item);
      if (maxQty <= 0) {
        onNotify?.(isByProjectModeRef.current ? "None left in project" : "Item Out of Stock");
        return;
      }
      if (selectedItemIdRef.current === item.id) {
        if (selectedQtyRef.current >= maxQty) {
          onNotify?.(isByProjectModeRef.current ? "Max checked-out qty selected" : "Item Out of Stock");
          return;
        }
        setSelectedQty((q) => Math.min(q + 1, maxQty));
      } else {
        setSelectedItemId(item.id);
        setSelectedQty(1);
      }
    },
    [getAvailableQty, onNotify]
  );

  const handleDrawerToggle = useCallback(
    (item: Item, isSelected: boolean) => {
      const maxQty = getAvailableQty(item);
      if (isSelected) {
        setSelectedItemId(null);
        setSelectedQty(1);
      } else if (maxQty <= 0) {
        onNotify?.(isByProjectModeRef.current ? "None left in project" : "Item Out of Stock");
      } else {
        setSelectedItemId(item.id);
        setSelectedQty(1);
      }
    },
    [getAvailableQty, onNotify]
  );

  const handleAdjustSelectedQty = useCallback(
    (item: Item, delta: number) => {
      const maxQty = getAvailableQty(item);
      if (delta > 0) {
        if (selectedQtyRef.current >= maxQty) {
          onNotify?.(isByProjectModeRef.current ? "Max checked-out qty selected" : "Item Out of Stock");
          return;
        }
        setSelectedQty((q) => Math.min(q + 1, maxQty));
      } else {
        if (selectedQtyRef.current <= 1) return;
        setSelectedQty((q) => Math.max(1, q - 1));
      }
    },
    [getAvailableQty, onNotify]
  );

  const handleDropOnProject = useCallback(
    (targetId: string, dataTransferId?: string) => {
      const id = dataTransferId || dragItemIdRef.current;
      if (id) {
        const draggedItem = itemMap.get(id);
        const qtyToMove = id === selectedItemIdRef.current ? selectedQtyRef.current : 1;
        if (targetId === BY_PROJECT_SPARE_ID || targetId === BY_PROJECT_CONSUMED_ID) {
          const projId = activeFilterProjIdRef.current;
          const avail = draggedItem ? activeProjectAllocMapRef.current.get(id) ?? 0 : 0;
          if (projId && avail > 0) {
            const clamped = Math.min(qtyToMove, avail);
            if (targetId === BY_PROJECT_SPARE_ID) {
              onAllocate(id, projId, -clamped, sourceLabel);
            } else {
              onConsume(id, projId, clamped, sourceLabel);
            }
            triggerBucketFlash(targetId);
          }
        } else {
          onAllocate(id, targetId, qtyToMove, sourceLabel);
          if (draggedItem && draggedItem.quantity > 0) {
            triggerBucketFlash(targetId);
          }
        }
        if (id === selectedItemIdRef.current) {
          setSelectedItemId(null);
          setSelectedQty(1);
        }
      }
      dragItemIdRef.current = null;
      setMouseDropTarget(null);
    },
    [itemMap, onAllocate, onConsume, sourceLabel, triggerBucketFlash]
  );

  const handleMouseDragStart = useCallback((e: React.DragEvent<HTMLDivElement>, item: Item) => {
    e.dataTransfer.setData("text/plain", item.id);
    e.dataTransfer.effectAllowed = "move";
    dragItemIdRef.current = item.id;
    const qty = item.id === selectedItemIdRef.current ? selectedQtyRef.current : 1;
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
    window.requestAnimationFrame(() => ghost.remove());
  }, []);

  const handleMouseDragEnd = useCallback(() => {
    dragItemIdRef.current = null;
    setMouseDropTarget(null);
  }, []);

  const handleRowTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>, item: Item) => {
      if (getAvailableQty(item) <= 0) return;
      if ((e.target as HTMLElement).closest("button")) return;
      clearLongPressTimer();
      const t = e.touches[0];
      const qty = item.id === selectedItemIdRef.current ? selectedQtyRef.current : 1;
      touchDragRef.current = {
        itemId: item.id,
        name: item.name,
        qty,
        startX: t.clientX,
        startY: t.clientY,
        active: false,
        sourceEl: e.currentTarget,
      };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const state = touchDragRef.current;
        if (!state || state.active || state.itemId !== item.id) return;
        activateTouchDrag(state.startX, state.startY);
      }, 220);
    },
    [activateTouchDrag, clearLongPressTimer, getAvailableQty]
  );

  const handleRowTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = touchDragRef.current;
      if (!state) return;
      const t = e.touches[0];
      const dx = Math.abs(t.clientX - state.startX);
      const dy = Math.abs(t.clientY - state.startY);
      if (!state.active) {
        if (dy > 10 && dy >= dx) {
          clearLongPressTimer();
          touchDragRef.current = null;
          return;
        }
        if (dx > 14 && dx > dy) {
          clearLongPressTimer();
          activateTouchDrag(t.clientX, t.clientY);
          return;
        }
        return;
      }
      updateTouchGhostPosition(t.clientX, t.clientY);
    },
    [activateTouchDrag, clearLongPressTimer, updateTouchGhostPosition]
  );

  const handleRowTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      clearLongPressTimer();
      const state = touchDragRef.current;
      const targetProjId = activeTouchBucketIdRef.current;
      touchDragRef.current = null;
      clearTouchDragVisuals();
      if (!state || !state.active) return;
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 80);
      if (targetProjId) {
        handleDropOnProject(targetProjId, state.itemId);
      } else {
        // Fallback check on changedTouches in case finger jumped on final frame
        const t = e.changedTouches[0];
        if (t) {
          const el = document.elementFromPoint(t.clientX, t.clientY);
          const bucketEl = el?.closest("[data-bucket-id]") as HTMLElement | null;
          if (bucketEl?.dataset.bucketId) {
            handleDropOnProject(bucketEl.dataset.bucketId, state.itemId);
            return;
          }
        }
        dragItemIdRef.current = null;
      }
    },
    [clearLongPressTimer, clearTouchDragVisuals, handleDropOnProject]
  );

  const handleRowTouchCancel = useCallback(() => {
    clearLongPressTimer();
    touchDragRef.current = null;
    dragItemIdRef.current = null;
    clearTouchDragVisuals();
  }, [clearLongPressTimer, clearTouchDragVisuals]);

  const handleKioskProjectClick = useCallback(
    (proj: ProjectBucket) => {
      const selId = selectedItemIdRef.current;
      if (!selId) return;
      const selItem = itemMap.get(selId);
      if (selItem) {
        onAllocate(selItem.id, proj.id, selectedQtyRef.current, sourceLabel);
        if (selItem.quantity > 0) {
          triggerBucketFlash(proj.id);
        }
      }
      setSelectedItemId(null);
      setSelectedQty(1);
    },
    [itemMap, onAllocate, sourceLabel, triggerBucketFlash]
  );

  const handleByProjectActionClick = useCallback(
    (actionId: typeof BY_PROJECT_SPARE_ID | typeof BY_PROJECT_CONSUMED_ID) => {
      const selId = selectedItemIdRef.current;
      const projId = activeFilterProjIdRef.current;
      if (!selId || !projId) return;
      const avail = activeProjectAllocMapRef.current.get(selId) ?? 0;
      if (avail > 0) {
        const qty = Math.min(selectedQtyRef.current, avail);
        if (actionId === BY_PROJECT_SPARE_ID) {
          onAllocate(selId, projId, -qty, sourceLabel);
        } else {
          onConsume(selId, projId, qty, sourceLabel);
        }
        triggerBucketFlash(actionId);
      }
      setSelectedItemId(null);
      setSelectedQty(1);
    },
    [onAllocate, onConsume, sourceLabel, triggerBucketFlash]
  );

  const handleProjectDragEnter = useCallback((projId: string) => {
    setMouseDropTarget(projId);
  }, []);

  const handleProjectDragOver = useCallback((e: React.DragEvent<HTMLDivElement>, projId: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setMouseDropTarget((prev) => (prev === projId ? prev : projId));
  }, []);

  const handleProjectDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setMouseDropTarget(null);
    }
  }, []);

  const handleProjectDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>, projId: string) => {
      e.preventDefault();
      const dtId = e.dataTransfer.getData("text/plain");
      handleDropOnProject(projId, dtId);
    },
    [handleDropOnProject]
  );

  const getUnitName = (item: Item) => {
    if (!item.home_bin_tag_id) return "";
    const bin = binUnitMap.binById.get(item.home_bin_tag_id);
    const shelf = bin ? binUnitMap.shelfById.get(bin.shelf_id) : undefined;
    const unit = shelf ? binUnitMap.unitById.get(shelf.storage_unit_id) : undefined;
    return unit ? unit.name.split(":")[0] : "";
  };

  const compareAllocByName = useCallback(
    (a: { item_id: string }, b: { item_id: string }) =>
      (itemMap.get(a.item_id)?.name ?? "").localeCompare(
        itemMap.get(b.item_id)?.name ?? "",
        undefined,
        { sensitivity: "base", numeric: true }
      ),
    [itemMap]
  );

  // Only compute per-project allocation lists in Wiki Quick Move variant (Kiosk Check Out cards don't display them)
  const wikiAllocationsByProject = useMemo(() => {
    if (isKiosk) return null;
    const m = new Map<string, ProjectAllocation[]>();
    for (const a of data.allocations) {
      if (a.quantity <= 0) continue;
      const list = m.get(a.project_id) ?? [];
      list.push(a);
      m.set(a.project_id, list);
    }
    m.forEach((list) => list.sort(compareAllocByName));
    return m;
  }, [isKiosk, data.allocations, compareAllocByName]);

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

  const activeCheckInProj = projectMap.get(checkInProjId) ?? data.projects[0] ?? null;
  const checkInAllocs = useMemo(() => {
    if (!isKiosk || kioskTab !== "checkin" || !activeCheckInProj) return [];
    return data.allocations
      .filter((a) => a.project_id === activeCheckInProj.id && a.quantity > 0)
      .sort(compareAllocByName);
  }, [isKiosk, kioskTab, activeCheckInProj, data.allocations, compareAllocByName]);

  const hasSelectedItem = Boolean(selectedItem);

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
            Modify Project Items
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
              {isKiosk && (
                <img
                  src={labLogoUrl}
                  alt="Lab Logo"
                  className="kiosk-home-logo"
                />
              )}
              <div className="kiosk-search-input-wrap">
                <input
                  ref={searchRef}
                  className="input"
                  placeholder="Search spare inventory by part, tag, spec, material, or home bin..."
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
              </div>
              <div className="kiosk-stock-wrap">
                {isKiosk ? (
                  <button
                    type="button"
                    className="kiosk-return-mode-btn"
                    onClick={() => {
                      setReturnMode((v) => {
                        const next = !v;
                        if (next) setShowNewProj(false);
                        return next;
                      });
                      setSelectedItemId(null);
                      setSelectedQty(1);
                    }}
                  >
                    {returnMode ? "Lab Inventory" : "View Project / Return Items"}
                  </button>
                ) : (
                  <select
                    className="input"
                    style={{ width: "auto", minWidth: 130 }}
                    value={stockFilter}
                    onChange={(e) => {
                      setStockFilter(e.target.value as "all" | "in_stock" | "out");
                      setSelectedItemId(null);
                      setSelectedQty(1);
                    }}
                  >
                    <option value="all">All Stock</option>
                    <option value="in_stock">In Stock (&gt;0)</option>
                    <option value="out">Out of Stock (0)</option>
                  </select>
                )}
              </div>
            </div>

            <TagFilterBar
              tagSchema={data.tag_schema}
              items={data.items}
              selectedTags={selectedTags}
              onToggleTag={handleToggleTag}
              onClearAll={handleClearTags}
              matchMode={tagMatchMode}
              onChangeMatchMode={setTagMatchMode}
              freqOnly={freqOnly}
              onToggleFreqOnly={handleToggleFreqOnly}
              freqCount={data.frequency?.length ?? 0}
              lastSyncedAt={lastSyncedAt}
              lastBackupAt={data.last_backup_at ?? null}
              variant={isKiosk ? "kiosk" : "portal"}
            />
          </div>

          <div className="kiosk-main" style={isKiosk ? { padding: 0, gap: 0 } : undefined}>
            {/* LEFT PANE: RESULTS / SPARE INVENTORY */}
            <div
              className="pane"
              style={
                isKiosk
                  ? { borderRadius: 0, border: "none", borderRight: "1px solid var(--border)" }
                  : undefined
              }
            >
              <div
                className="pane-header"
                style={isKiosk ? { minHeight: 38, padding: "4px 12px" } : undefined}
              >
                {isKiosk && isByProjectMode ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span style={{ color: "#000000", whiteSpace: "nowrap" }}>Project:</span>
                    <select
                      aria-label="Select project"
                      className="kiosk-header-project-select"
                      style={
                        activeFilterProject
                          ? {
                              backgroundColor: activeFilterProject.color,
                              borderColor: activeFilterProject.color,
                            }
                          : undefined
                      }
                      value={activeFilterProject?.id ?? ""}
                      onChange={(e) => handleChangeFilterProjectId(e.target.value)}
                    >
                      {data.projects.length === 0 ? (
                        <option value="">No projects</option>
                      ) : (
                        data.projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))
                      )}
                    </select>
                    <span style={{ whiteSpace: "nowrap" }}>
                      {(() => {
                        const totalUnits = filteredItems.reduce(
                          (sum, it) => sum + (activeProjectAllocMap.get(it.id) ?? 0),
                          0
                        );
                        return `(${filteredItems.length} unique, ${totalUnits} total)`;
                      })()}
                    </span>
                  </div>
                ) : (
                  <span style={{ whiteSpace: "nowrap" }}>
                    {isKiosk
                      ? (() => {
                          const totalUnits = filteredItems.reduce((sum, it) => sum + it.quantity, 0);
                          return `${freqOnly ? "★ Freq. " : ""}Results (${filteredItems.length} unique, ${totalUnits} total)`;
                        })()
                      : `${freqOnly ? "★ Freq. " : ""}Spare Inventory (${filteredItems.length})`}
                  </span>
                )}
                {(selectedTags.length > 0 || (isKiosk && !isByProjectMode)) && (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    {selectedTags.length >= 2 && (
                      <button
                        type="button"
                        className="pill pill-match-mode"
                        style={{ padding: "4px 10px", fontSize: 12, lineHeight: 1.2 }}
                        onClick={() => setTagMatchMode((m) => (m === "all" ? "any" : "all"))}
                        title="Switch between requiring ALL selected tags (AND) or ANY selected tag (OR)"
                      >
                        Match: {tagMatchMode === "all" ? "All" : "Any"}
                      </button>
                    )}
                    {selectedTags.length > 0 && (
                      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--primary)", whiteSpace: "nowrap" }}>
                        {selectedTags.length} {selectedTags.length === 1 ? "tag" : "tags"} active
                      </span>
                    )}
                    {isKiosk && !isByProjectMode && (
                      <select
                        aria-label="Filter by stock status"
                        className="kiosk-header-stock-select"
                        value={stockFilter}
                        onChange={(e) => {
                          setStockFilter(e.target.value as "all" | "in_stock" | "out");
                          setSelectedItemId(null);
                          setSelectedQty(1);
                        }}
                      >
                        <option value="all">All Stock</option>
                        <option value="in_stock">In Stock (&gt;0)</option>
                        <option value="out">Out of Stock (0)</option>
                      </select>
                    )}
                  </div>
                )}
              </div>
              <div
                ref={resultsScrollRef}
                className="pane-scroll"
                style={isKiosk ? { padding: 8, gap: 8 } : undefined}
                onScroll={isKiosk ? handleResultsScroll : undefined}
              >
                {isKiosk
                  ? filteredItems.length === 0 && isByProjectMode
                    ? (
                        <div style={{ padding: 24, textAlign: "center", color: "var(--muted)" }}>
                          No items currently checked out to{" "}
                          <strong>{activeFilterProject?.name ?? "this project"}</strong>.
                        </div>
                      )
                    : (
                        <>
                          {filteredItems.slice(0, visibleCount).map((item) => {
                            const isSelected = selectedItemId === item.id;
                            const availQty = isByProjectMode
                              ? activeProjectAllocMap.get(item.id) ?? 0
                              : item.quantity;
                            return (
                              <KioskResultRow
                                key={item.id}
                                item={item}
                                availableQty={availQty}
                                qtyMode={isByProjectMode ? "project" : "spare"}
                                isSelected={isSelected}
                                selectedQty={isSelected ? selectedQty : 1}
                                isPinned={Boolean(freqMap.get(item.id)?.is_pinned)}
                                onRowClick={handleSelectItemTap}
                                onDrawerToggle={handleDrawerToggle}
                                onAdjustQty={handleAdjustSelectedQty}
                                onOpenDetails={setPhotoItem}
                                onMouseDragStart={handleMouseDragStart}
                                onMouseDragEnd={handleMouseDragEnd}
                                onRowTouchStart={handleRowTouchStart}
                                onRowTouchMove={handleRowTouchMove}
                                onRowTouchEnd={handleRowTouchEnd}
                                onRowTouchCancel={handleRowTouchCancel}
                              />
                            );
                          })}
                          {visibleCount < filteredItems.length && (
                            <button
                              type="button"
                              className="btn"
                              style={{ width: "100%", padding: "12px", flexShrink: 0 }}
                              onClick={() =>
                                setVisibleCount((prev) =>
                                  Math.min(prev + KIOSK_RENDER_CHUNK, filteredItems.length)
                                )
                              }
                            >
                              Load more ({filteredItems.length - visibleCount} remaining)
                            </button>
                          )}
                        </>
                      )
                  : filteredItems.map((item) => {
                      const unitShort = getUnitName(item);
                      const isSelected = selectedItemId === item.id;
                      return (
                        <div
                          key={item.id}
                          className={`item-card ${isSelected ? "selected" : ""} ${
                            item.quantity <= 0 ? "out-of-stock" : ""
                          }`}
                          draggable={item.quantity > 0}
                          onDragStart={(e) => handleMouseDragStart(e, item)}
                          onDragEnd={handleMouseDragEnd}
                          onClick={() => handleSelectItemTap(item)}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="item-title">
                              {freqMap.get(item.id)?.is_pinned && (
                                <span style={{ color: "#d97706", marginRight: 6 }}>★</span>
                              )}
                              {item.name}
                            </div>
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
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPhotoItem(item);
                              }}
                            >
                              Details
                            </button>
                            {isSelected && (
                              <div className="select-qty-stepper" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  className="select-qty-btn"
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
                      );
                    })}
                {filteredItems.length === 0 && (
                  <div style={{ padding: 24, textAlign: "center", color: "var(--muted)" }}>
                    No matching parts found.
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT PANE: AVAILABLE PROJECTS */}
            <div
              className="pane"
              style={isKiosk ? { borderRadius: 0, border: "none" } : undefined}
            >
              <div
                className="pane-header"
                style={isKiosk ? { padding: "0 10px 0 12px", minHeight: 38 } : undefined}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span style={{ whiteSpace: "nowrap" }}>
                    {isKiosk && isByProjectMode ? "Move Project Items To" : "Projects"}
                  </span>
                  {isKiosk && hasSelectedItem && (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        padding: "3px 9px",
                        borderRadius: 999,
                        background: "var(--danger)",
                        color: "#ffffff",
                        fontSize: 12,
                        fontWeight: 700,
                        lineHeight: 1.2,
                        whiteSpace: "nowrap",
                      }}
                    >
                      Select item destination
                    </span>
                  )}
                </div>
                {isKiosk ? (
                  !isByProjectMode && (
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
                  )
                ) : (
                  <button className="btn btn-sm" onClick={() => setShowNewProj((v) => !v)}>
                    + Project
                  </button>
                )}
              </div>
              <div
                ref={projectsScrollRef}
                className="pane-scroll"
                style={isKiosk ? { padding: 8, gap: 8 } : undefined}
              >
                {showNewProj && !isByProjectMode && (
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
                        placeholder={isKiosk ? "Quick project name..." : "New project name..."}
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

                {isKiosk
                  ? isByProjectMode
                    ? (
                        <>
                          {[
                            {
                              id: BY_PROJECT_SPARE_ID as typeof BY_PROJECT_SPARE_ID,
                              label: "Spare Inventory",
                              color: "#059669",
                            },
                            {
                              id: BY_PROJECT_CONSUMED_ID as typeof BY_PROJECT_CONSUMED_ID,
                              label: "Consumed",
                              color: "#dc2626",
                            },
                          ].map((action) => {
                            const isDropTarget = mouseDropTarget === action.id;
                            const isFlashing = flashedBucketId === action.id;
                            return (
                              <div
                                key={action.id}
                                data-bucket-id={action.id}
                                className={`bucket-card kiosk-bucket-card ${
                                  hasSelectedItem ? "ready-target" : ""
                                } ${isDropTarget ? "drop-active" : ""}`}
                                style={{
                                  backgroundColor:
                                    isDropTarget || isFlashing
                                      ? hexToRgba(action.color, 0.5)
                                      : hexToRgba(action.color, 0.25),
                                  borderColor:
                                    hasSelectedItem || isFlashing ? action.color : "transparent",
                                }}
                                onDragEnter={(e) => {
                                  e.preventDefault();
                                  handleProjectDragEnter(action.id);
                                }}
                                onDragOver={(e) => handleProjectDragOver(e, action.id)}
                                onDragLeave={handleProjectDragLeave}
                                onDrop={(e) => handleProjectDrop(e, action.id)}
                                onClick={() => handleByProjectActionClick(action.id)}
                              >
                                <div className="bucket-header">
                                  <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                                    <span>{action.label}</span>
                                    {hasSelectedItem && (
                                      <span
                                        style={{
                                          color: action.color,
                                          fontSize: 15,
                                          fontWeight: 700,
                                          flexShrink: 0,
                                        }}
                                      >
                                        Select
                                      </span>
                                    )}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </>
                      )
                    : data.projects.map((proj) => (
                        <KioskProjectCard
                          key={proj.id}
                          proj={proj}
                          hasSelectedItem={hasSelectedItem}
                          isDropTarget={mouseDropTarget === proj.id}
                          isFlashing={flashedBucketId === proj.id}
                          onProjectClick={handleKioskProjectClick}
                          onProjectDragEnter={handleProjectDragEnter}
                          onProjectDragOver={handleProjectDragOver}
                          onProjectDragLeave={handleProjectDragLeave}
                          onProjectDrop={handleProjectDrop}
                        />
                      ))
                  : data.projects.map((proj) => {
                      const bucketAllocs = wikiAllocationsByProject?.get(proj.id) ?? [];
                      const totalUnits = bucketAllocs.reduce((sum, a) => sum + a.quantity, 0);
                      const isExpanded = expandedProjectId === proj.id;

                      return (
                        <div
                          key={proj.id}
                          data-bucket-id={proj.id}
                          className={`bucket-card ${mouseDropTarget === proj.id ? "drop-active" : ""}`}
                          style={{
                            borderLeft: `5px solid ${proj.color}`,
                            padding: "12px",
                          }}
                          onDragEnter={(e) => {
                            e.preventDefault();
                            setMouseDropTarget(proj.id);
                          }}
                          onDragOver={(e) => handleProjectDragOver(e, proj.id)}
                          onDragLeave={handleProjectDragLeave}
                          onDrop={(e) => handleProjectDrop(e, proj.id)}
                          onClick={() => {
                            if (selectedItem) {
                              onAllocate(selectedItem.id, proj.id, selectedQty, sourceLabel);
                              setSelectedItemId(null);
                              setSelectedQty(1);
                            } else {
                              setExpandedProjectId(isExpanded ? null : proj.id);
                            }
                          }}
                        >
                          <div className="bucket-header">
                            <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                {proj.name}
                              </span>
                              {proj.is_incomplete && (
                                <span className="badge badge-project">Incomplete</span>
                              )}
                            </span>
                            <span className="badge">
                              {bucketAllocs.length} parts ({totalUnits} units)
                            </span>
                          </div>

                          {proj.description && (
                            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                              {proj.description}
                            </div>
                          )}

                          {bucketAllocs.length > 0 && (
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
          <div className="kiosk-checkin-header">
            <div
              className="kiosk-checkin-project-display"
              style={
                activeCheckInProj
                  ? {
                      backgroundColor: hexToRgba(activeCheckInProj.color, 0.25),
                      borderLeft: `6px solid ${activeCheckInProj.color}`,
                    }
                  : undefined
              }
            >
              <span className="kiosk-checkin-project-name">
                {activeCheckInProj?.name ?? "No Project Selected"}
              </span>
              {activeCheckInProj?.is_incomplete && (
                <span
                  className="badge badge-project"
                  title="Quick-created on Kiosk — complete metadata on Wiki Portal"
                >
                  Incomplete
                </span>
              )}
            </div>
            <button
              type="button"
              className="kiosk-nav-btn active kiosk-return-btn"
              onClick={() => {
                setCheckInSelectedItemId(null);
                setCheckInSelectedQty(1);
                setKioskTab("checkout");
              }}
            >
              Return to Inventory
            </button>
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
                      className={`item-card kiosk-result-row ${isCheckInSelected ? "selected" : ""}`}
                      style={{ cursor: "pointer" }}
                      onClick={() => handleSelectCheckInTap(alloc.item_id, alloc.quantity)}
                    >
                      <div className="kiosk-result-row-body" style={{ flexWrap: "wrap" }}>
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

      {/* Permanently mounted ghost element updated directly via ref + rAF (zero React renders during drag) */}
      <div ref={ghostElRef} className="drag-ghost-rect" style={{ display: "none" }} aria-hidden="true">
        <span ref={ghostNameRef} className="drag-ghost-name" />
        <span ref={ghostQtyRef} className="drag-ghost-qty" />
      </div>

      {photoItem && (
        <Suspense fallback={null}>
          <ShelfPhotoModal
            item={itemMap.get(photoItem.id) ?? photoItem}
            binTags={data.bin_tags}
            shelves={data.shelves}
            storageUnits={data.storage_units}
            allocations={data.allocations}
            projects={data.projects}
            thumbWidth={isKiosk ? 360 : 560}
            onClose={() => setPhotoItem(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
