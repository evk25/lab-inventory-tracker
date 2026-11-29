import { memo, useMemo, useState } from "react";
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
  lastSyncedAt?: string | null;
  lastBackupAt?: string | null;
  variant?: "kiosk" | "portal";
}

function formatTimestamp(iso: string | null | undefined, emptyLabel: string): string {
  if (!iso) return emptyLabel;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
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
  lastSyncedAt,
  lastBackupAt,
  variant = "kiosk",
}: Props) {
  const [debugOpen, setDebugOpen] = useState(false);
  const isKiosk = variant === "kiosk";

  const mainTags = useMemo(() => {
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

    return main;
  }, [tagSchema, items]);

  const selectedSet = useMemo(
    () => new Set(selectedTags.map((t) => t.toLowerCase())),
    [selectedTags]
  );

  const pillClass = isKiosk ? "pill kiosk-filter-pill" : "pill";
  const hasFilters = selectedTags.length > 0 || freqOnly;

  return (
    <div className="tag-filter-wrapper">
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

        {!isKiosk && selectedTags.length >= 2 && (
          <button
            type="button"
            className={`${pillClass} pill-match-mode`}
            onClick={() => onChangeMatchMode(matchMode === "all" ? "any" : "all")}
            title="Switch between requiring ALL selected tags (AND) or ANY selected tag (OR)"
          >
            Match: {matchMode === "all" ? "All" : "Any"}
          </button>
        )}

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

        {isKiosk && (
          <button
            type="button"
            className={`${pillClass} pill-debug ${debugOpen ? "active" : ""}`}
            onClick={() => setDebugOpen(true)}
            aria-expanded={debugOpen}
          >
            Debug
          </button>
        )}
      </div>

      {debugOpen && (
        <div className="modal-backdrop" onClick={() => setDebugOpen(false)}>
          <div
            className="modal-card debug-modal-card"
            role="dialog"
            aria-label="Kiosk Debug Info"
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <span style={{ fontWeight: 700, fontSize: 17 }}>Kiosk Debug Info</span>
              <button type="button" className="btn btn-sm" onClick={() => setDebugOpen(false)}>
                Close
              </button>
            </div>
            <div className="debug-info-list">
              <div className="debug-info-row">
                <span className="debug-info-label">Last Server Sync</span>
                <span className="debug-info-value">
                  {formatTimestamp(lastSyncedAt, "Not yet synced (showing cache)")}
                </span>
              </div>
              <div className="debug-info-row">
                <span className="debug-info-label">Last DB Backup</span>
                <span className="debug-info-value">
                  {formatTimestamp(lastBackupAt, "No local backup found")}
                </span>
              </div>
            </div>
            <div className="debug-credit">
              <div>Built by Evan Kaba &apos;27</div>
              <div style={{ fontWeight: 600, fontSize: 12, marginTop: 2 }}>github:evk25</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
