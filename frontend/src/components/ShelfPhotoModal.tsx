import { useState } from "react";
import type { BinTag, Item, ProjectAllocation, ProjectBucket, Shelf, StorageUnit } from "../types";

interface Props {
  item: Item;
  binTags: BinTag[];
  shelves: Shelf[];
  storageUnits: StorageUnit[];
  allocations?: ProjectAllocation[];
  projects?: ProjectBucket[];
  thumbWidth?: number;
  onClose: () => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec((hex || "").trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function toThumbnailUrl(photoUrl: string | null, width = 560): string | null {
  if (!photoUrl) return null;
  if (photoUrl.startsWith("/media/attachments/")) {
    const rest = photoUrl.slice("/media/attachments/".length);
    return `/media/thumbs/attachments/${rest}?w=${width}`;
  }
  if (photoUrl.startsWith("/media/uploads/")) {
    const rest = photoUrl.slice("/media/uploads/".length);
    return `/media/thumbs/uploads/${rest}?w=${width}`;
  }
  return photoUrl;
}

export function ShelfPhotoModal({
  item,
  binTags,
  shelves,
  storageUnits,
  allocations = [],
  projects = [],
  thumbWidth = 560,
  onClose,
}: Props) {
  const [showFullRes, setShowFullRes] = useState(false);

  const bin = binTags.find((b) => b.id === item.home_bin_tag_id);
  const shelf = bin ? shelves.find((s) => s.id === bin.shelf_id) : undefined;
  const unit = shelf ? storageUnits.find((u) => u.id === shelf.storage_unit_id) : undefined;
  const rawPhotoUrl = shelf?.photo_url || unit?.photo_url || null;
  const displayPhotoUrl = showFullRes ? rawPhotoUrl : toThumbnailUrl(rawPhotoUrl, thumbWidth);
  const siblingBins = shelf ? binTags.filter((b) => b.shelf_id === shelf.id) : [];

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const bucketEntries = allocations
    .filter((a) => a.item_id === item.id && a.quantity > 0)
    .map((a) => ({
      projectId: a.project_id,
      project: projectMap.get(a.project_id),
      quantity: a.quantity,
    }))
    .sort((a, b) =>
      (a.project?.name ?? a.projectId).localeCompare(b.project?.name ?? b.projectId, undefined, {
        sensitivity: "base",
        numeric: true,
      })
    );
  const totalCheckedOut = bucketEntries.reduce((sum, entry) => sum + entry.quantity, 0);

  const unitShort = unit ? unit.name.split(":")[0].trim() : "";
  const homeLabel = (bin?.label || item.home_location_label || "Unassigned").trim();
  const locationParts: string[] = [];
  for (const part of [unitShort, shelf?.label?.trim() || "", homeLabel]) {
    if (!part) continue;
    if (!locationParts.some((p) => p.toLowerCase() === part.toLowerCase())) {
      locationParts.push(part);
    }
  }
  const unifiedHomePath = locationParts.join(" → ");

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card locate-modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 17 }}>{item.name}</div>
            {(item.description || item.specs || item.material) && (
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                {[item.description, item.specs, item.material].filter(Boolean).join(" • ")}
              </div>
            )}
            <div className="item-meta" style={{ marginTop: 6 }}>
              <span className="badge badge-home" style={{ fontSize: 12, padding: "3px 9px" }}>
                Home: {unifiedHomePath}
              </span>
              <span className={`badge ${item.quantity === 0 ? "badge-low" : ""}`}>
                Spare: {item.quantity}
              </span>
              <span className={`badge ${totalCheckedOut > 0 ? "badge-project" : ""}`}>
                Out: {totalCheckedOut}
              </span>
              {(item.tags ?? []).map((tag) => (
                <span
                  key={tag}
                  className={`badge ${/^eagle\s+\d+$/i.test(tag) ? "badge-platform" : ""}`}
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
          <button className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="locate-grid">
          {/* INSTANT NATIVE LAB FLOORPLAN GRAPHIC */}
          <div className="locate-panel">
            <div className="locate-panel-title">Lab Location Map</div>
            <svg
              className="locate-floorplan-svg"
              viewBox="0 0 100 96"
              role="img"
              aria-label={`Lab floorplan highlighting ${unit?.name ?? "storage unit"}`}
            >
              <rect x="1" y="1" width="98" height="94" rx="3" fill="#f8fafc" stroke="#cbd5e1" strokeWidth="1" />
              {storageUnits.map((u) => {
                const isTarget = unit?.id === u.id;
                const shortName = u.name.split(":")[0];
                const cx = u.map_x + u.width / 2;
                const cy = u.map_y + u.height / 2;
                return (
                  <g key={u.id}>
                    <rect
                      x={u.map_x}
                      y={u.map_y}
                      width={u.width}
                      height={u.height}
                      rx="2"
                      fill={isTarget ? "#2563eb" : "#e2e8f0"}
                      stroke={isTarget ? "#1e40af" : "#94a3b8"}
                      strokeWidth={isTarget ? "1.6" : "0.8"}
                    />
                    <text
                      x={cx}
                      y={cy}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fill={isTarget ? "#ffffff" : "#334155"}
                      fontSize="3.4"
                      fontWeight={isTarget ? "700" : "600"}
                    >
                      {shortName}
                    </text>
                  </g>
                );
              })}
            </svg>
            <div className="locate-panel-caption">
              {unit ? (
                <>
                  <strong>{unit.name}</strong>
                  {shelf ? ` • ${shelf.label}` : ""}
                </>
              ) : (
                "Storage unit not mapped yet"
              )}
            </div>
          </div>

          {/* FAST LOW-RES SHELF PHOTO PREVIEW */}
          <div className="locate-panel">
            <div className="locate-panel-title" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>{showFullRes ? "Shelf Photo (Full Res)" : "Shelf Preview (Fast Low-Res)"}</span>
              {rawPhotoUrl && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ padding: "2px 7px", fontSize: 11 }}
                  onClick={() => setShowFullRes((v) => !v)}
                >
                  {showFullRes ? "Use Fast Preview" : "Load Full Res"}
                </button>
              )}
            </div>

            {displayPhotoUrl ? (
              <div className="photo-stage locate-photo-stage">
                <img src={displayPhotoUrl} alt={shelf?.label ?? "Shelf"} />
                {siblingBins.map((b) => (
                  <div
                    key={b.id}
                    className={`bin-overlay ${b.id === bin?.id ? "highlight" : ""}`}
                    style={{ left: `${b.x_pct}%`, top: `${b.y_pct}%` }}
                  >
                    {b.label}
                  </div>
                ))}
              </div>
            ) : (
              <div
                style={{
                  padding: 24,
                  textAlign: "center",
                  color: "var(--muted)",
                  border: "1px dashed var(--border)",
                  borderRadius: 8,
                  fontSize: 13,
                }}
              >
                No shelf photo attached yet for this bin. You can upload/tag one in the Portal.
              </div>
            )}
          </div>
        </div>

        {/* SCROLLABLE LIST OF BUCKETS HOLDING THIS ITEM */}
        <div className="locate-panel">
          <div className="locate-panel-title" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span>Checked Out in Projects</span>
            <span className="badge" style={{ textTransform: "none", letterSpacing: 0 }}>
              {bucketEntries.length} {bucketEntries.length === 1 ? "project" : "projects"}
              {totalCheckedOut > 0 ? ` · ${totalCheckedOut} ${totalCheckedOut === 1 ? "unit" : "units"}` : ""}
            </span>
          </div>
          {bucketEntries.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--muted)", padding: "6px 2px" }}>
              All units are currently in the Home Bin.
            </div>
          ) : (
            <div className="locate-buckets-list">
              {bucketEntries.map(({ projectId, project, quantity }) => {
                const color = project?.color ?? "#00a3d2";
                const tintBg = hexToRgba(color, 0.25);
                return (
                  <div
                    key={projectId}
                    className="locate-bucket-row"
                    style={{ background: tintBg }}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {project?.name ?? projectId}
                      </strong>
                      {project?.is_incomplete && (
                        <span className="badge badge-project" style={{ fontSize: 10, padding: "1px 6px" }}>
                          Incomplete
                        </span>
                      )}
                    </span>
                    <span className="badge" style={{ background: "#ffffff", fontWeight: 700, flexShrink: 0 }}>
                      Qty: {quantity}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
