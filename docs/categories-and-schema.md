# Inventory Categories & Import Schema

This document defines the public taxonomy and data schema used by the **Quadrotor Control and Perception Lab** inventory system. Actual lab inventory records and shelf photos live in `confidential/` (gitignored) and are never committed to the repository.

---

## Configurable Tag Schema (`backend/tags_schema.json`)

Items are organized with **multi-tag assignment** (`ITEM.tags: string[]`) instead of a single rigid category. The default tag taxonomy lives in [`backend/tags_schema.json`](../backend/tags_schema.json) and is served to both the Kiosk and Desktop Portal via `GET /api/tags/schema` (and `GET /api/bootstrap`).

Edit `backend/tags_schema.json` to add, rename, or reorganize tag groups without modifying application code:

| Group ID | Label | Tags |
| --- | --- | --- |
| `subsystem` | **Subsystem & Type** | `Propulsion`, `Motors`, `Propellers`, `Avionics`, `Power & Batteries`, `Perception`, `Cameras & Sensors`, `Compute`, `NVIDIA Jetson`, `Airframe`, `Drone Frames`, `Hardware & Fasteners`, `3D Printing`, `Filament`, `3D Prints`, `Consumables`, `Tools & Bench`, `Miscellaneous` |
| `platform` | **Platform** | `Eagle 1` through `Eagle 16` |
| `attributes` | **Attributes** | `Electronics`, `Mechanical`, `Flight Spares`, `High-Wear`, `Carbon Fiber`, `TPU`, `PETG`, `ASA`, `PLA` |

- Custom tags added via the Desktop Portal's **Tag Picker** are persisted per item and automatically appear in filter bars.
- Legacy `ITEM.category` is preserved as the primary fallback tag for backwards compatibility with legacy Markdown imports (`category_default_tags` in `backend/tags_schema.json`).

---

## Frequent / Popular Items (`item_frequency` / `Freq.`)

Popular, high-turnover parts (e.g., common propellers, motors, M3 fasteners, batteries) are tracked in the SQLite `item_frequency` table:

| Column | Purpose |
| --- | --- |
| `item_id` | Foreign key to `items.id` |
| `checkout_count` | Number of `CHECK_OUT` / `CONSUMED` events |
| `units_moved` | Cumulative units checked out or discarded |
| `is_pinned` | Manual pin (`★`) toggled via `PATCH /api/frequency/{item_id}` (or seeded from `frequent_seed_keywords` in `tags_schema.json`) |
| `last_used_at` | UTC timestamp of most recent usage |

Both the Kiosk (`★ Freq.` filter toggle) and Desktop Portal (dedicated **`★ Freq.`** tab) rank items by `is_pinned DESC, units_moved DESC, checkout_count DESC`.

---

## Legacy Public Part Categories (Import Mapping)

| Category | Subcategories / Scope |
| --- | --- |
| **Drone Frames** | Carbon fiber main plates, battery plates, arms, structural plates |
| **3D Printing** | **Prints** (custom mounts, landing gear, cages, brackets) & **Filament** (ASA, TPU, PLA, PETG, PA6-CF spools) |
| **NVIDIA Jetson / Compute** | Companion computers, carrier boards, heatsinks, SSDs, Wi-Fi cards, antennas |
| **Avionics** | Flight controllers, ESCs, receivers, telemetry, power regulators |
| **Motors** | Brushless motors and mounting hardware |
| **Propellers** | CW/CCW propellers by size and pitch |
| **Batteries** | LiPo packs, cell configurations, power leads |
| **Cameras / Sensors** | Depth/RGB cameras, LiDAR, IMUs, optical flow sensors |
| **Hardware & Fasteners** | Metric screws, locknuts, standoffs, heatshrink, connectors, vibration dampers |
| **Miscellaneous** | General consumables, adhesives, cables, and shared bench accessories |

---

## Storage Hierarchy

The lab's physical storage maps cleanly to the `ZONE → STORAGE_UNIT → SHELF → BIN_TAG` model:

- **Storage Units**: Racks (e.g., *Upper Rack*, *Lower Rack*), Shelves (e.g., *Middle Shelf*, *Right Shelf*), and portable organizers (e.g., *Hardware Caddy*, *Project Boxes*).
- **Shelves & Photos**: Each storage unit has one or more shelf/drawer photos.
- **Home Bins**: Individual bins, drawers, or labeled containers tagged on a shelf photo serve as each item's `home_bin_tag_id`.

---

## Item Metadata & Legacy Import Mapping

When bootstrapping from the existing Markdown inventory (`confidential/spare-parts-inventory.md`), columns map to the core `ITEM` schema as follows:

| Legacy Markdown Field | Target Domain Field | Notes |
| --- | --- | --- |
| `Name` | `ITEM.name` | Part or component name |
| Section Heading (`## ...`) | `ITEM.category` | Maps to the public categories above |
| `Quantity` | `ITEM.quantity` | Numeric count (notes/status flags extracted separately) |
| `Last Date Stocked` | `ITEM.last_stocked_at` | Preserved as last verified/restocked date |
| `Storage Location` | `ITEM.home_bin_tag_id` | Resolved to a `BIN_TAG` under a `SHELF` / `STORAGE_UNIT` |
| `Material` | `ITEM.material` | Relevant for frames, 3D prints, and fasteners |
| `Link 1` / `Link 2` | `ITEM.purchase_url`, `cad_url`, `slicer_url` | Split into typed links (vendor/purchase vs. CAD/slicer) |
| *(New)* | `ITEM.purchased_at` | Date the item was purchased |
| *(New)* | `ITEM.added_by` | Lab member who logged the item on arrival |
| *(New)* | `ITEM.current_project_id` | Null when in **Home Bin**; set when in a **Project Bucket** |
