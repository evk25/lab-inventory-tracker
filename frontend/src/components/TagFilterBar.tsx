import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Item, TagSchema } from "../types";

interface Props {
  tagSchema: TagSchema;
  items: Item[];
  selectedTags: string[];
  onToggleTag: (tag: string) => void;
  onClearAll: () => void;
  matchMode: "all" | "any";
  onChangeMatchMode: (mode: "all" | "any") => void;
  freqOnly?: boolean;
  onToggleFreqOnly?: () => void;
  freqCount?: number;
  variant?: "kiosk" | "portal";
}

export const TagFilterBar = memo(function TagFilterBar({
  tagSchema,
  items,
  selectedTags,
  onToggleTag,
  onClearAll,
  matchMode,
  onChangeMatchMode,
  freqOnly = false,
  onToggleFreqOnly,
  freqCount = 0,
  variant = "kiosk",
}: Props) {
  const [platformOpen, setPlatformOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const isKiosk = variant === "kiosk";

  useEffect(() => {
    if (!platformOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPlatformOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [platformOpen]);

  const { platformTags, mainTags } = useMemo(() => {
    const groups = tagSchema?.groups ?? [];
    const platGroup = groups.find((g) => g.id === "platform");
    const platList = platGroup ? platGroup.tags : Array.from({ length: 16 }, (_, i) => `Eagle ${i + 1}`);
    const platSet = new Set(platList.map((t) => t.toLowerCase()));

    const seen = new Set<string>();
    const main: string[] = [];

    for (const g of groups) {
      if (g.id === "platform") continue;
      for (const t of g.tags) {
        const key = t.toLowerCase();
        if (!seen.has(key) && !platSet.has(key)) {
          seen.add(key);
          main.push(t);
        }
      }
    }

    // Include any custom tags currently attached to items
    for (const it of items) {
      for (const t of it.tags ?? []) {
        const key = t.toLowerCase();
        if (!seen.has(key) && !platSet.has(key)) {
          seen.add(key);
          main.push(t);
        }
      }
    }

    return { platformTags: platList, mainTags: main };
  }, [tagSchema, items]);

  const selectedSet = useMemo(
    () => new Set(selectedTags.map((t) => t.toLowerCase())),
    [selectedTags]
  );

  const selectedPlatforms = useMemo(
    () => platformTags.filter((p) => selectedSet.has(p.toLowerCase())),
    [platformTags, selectedSet]
  );

  const pillClass = isKiosk ? "pill kiosk-filter-pill" : "pill";
  const hasFilters = selectedTags.length > 0 || freqOnly;

  return (
    <div className="tag-filter-wrapper" ref={popoverRef}>
      <div className={`pill-row ${isKiosk ? "kiosk-filter-row" : "portal-filter-row"}`}>
        <button
          type="button"
          className={`${pillClass} ${!hasFilters ? "active" : ""}`}
          onClick={onClearAll}
        >
          All
        </button>

        {onToggleFreqOnly && (
          <button
            type="button"
            className={`${pillClass} pill-freq ${freqOnly ? "active" : ""}`}
            onClick={onToggleFreqOnly}
            title="Show popular / frequently checked-out items"
          >
            ★ Freq.{freqCount > 0 ? ` (${freqCount})` : ""}
          </button>
        )}

        {selectedTags.length >= 2 && (
          <button
            type="button"
            className={`${pillClass} pill-match-mode`}
            onClick={() => onChangeMatchMode(matchMode === "all" ? "any" : "all")}
            title="Switch between requiring ALL selected tags (AND) or ANY selected tag (OR)"
          >
            Match: {matchMode === "all" ? "All" : "Any"}
          </button>
        )}

        {selectedPlatforms.map((plat) => (
          <button
            key={`sel-${plat}`}
            type="button"
            className={`${pillClass} pill-platform active`}
            onClick={() => onToggleTag(plat)}
            title={`Remove ${plat} filter`}
          >
            {plat} &times;
          </button>
        ))}

        {mainTags.map((tag) => {
          const isActive = selectedSet.has(tag.toLowerCase());
          return (
            <button
              key={tag}
              type="button"
              className={`${pillClass} ${isActive ? "active" : ""}`}
              onClick={() => onToggleTag(tag)}
            >
              {tag}
            </button>
          );
        })}

        <button
          type="button"
          className={`${pillClass} pill-platform ${selectedPlatforms.length > 0 || platformOpen ? "active" : ""}`}
          onClick={() => setPlatformOpen((v) => !v)}
          aria-expanded={platformOpen}
        >
          Platform{selectedPlatforms.length > 0 ? ` (${selectedPlatforms.length})` : ""} ▾
        </button>
      </div>

      {platformOpen && (
        <div className="platform-popover" role="dialog" aria-label="Filter by Platform">
          <div className="platform-popover-head">
            <span>Select Platform Tags (Eagle 1–16)</span>
            <div style={{ display: "flex", gap: 6 }}>
              {selectedPlatforms.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => selectedPlatforms.forEach((p) => onToggleTag(p))}
                >
                  Clear Platforms
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPlatformOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
          <div className="platform-grid">
            {platformTags.map((plat) => {
              const isActive = selectedSet.has(plat.toLowerCase());
              return (
                <button
                  key={plat}
                  type="button"
                  className={`pill pill-platform ${isActive ? "active" : ""}`}
                  style={{ width: "100%", textAlign: "center" }}
                  onClick={() => onToggleTag(plat)}
                >
                  {plat}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
});
