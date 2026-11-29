import { useMemo, useState } from "react";
import type { TagSchema } from "../types";

interface Props {
  tagSchema: TagSchema;
  value: string[];
  onChange: (nextTags: string[]) => void;
}

export function TagPicker({ tagSchema, value, onChange }: Props) {
  const [customTag, setCustomTag] = useState("");
  const selectedSet = useMemo(() => new Set(value.map((t) => t.toLowerCase())), [value]);

  const toggle = (tag: string) => {
    const key = tag.toLowerCase();
    if (selectedSet.has(key)) {
      onChange(value.filter((t) => t.toLowerCase() !== key));
    } else {
      onChange([...value, tag]);
    }
  };

  const addCustom = () => {
    const cleaned = customTag.trim().replace(/\s+/g, " ");
    if (!cleaned) return;
    if (!selectedSet.has(cleaned.toLowerCase())) {
      onChange([...value, cleaned]);
    }
    setCustomTag("");
  };

  const schemaTagSet = useMemo(() => {
    const s = new Set<string>();
    for (const g of tagSchema?.groups ?? []) {
      for (const t of g.tags) s.add(t.toLowerCase());
    }
    return s;
  }, [tagSchema]);

  const customSelected = value.filter((t) => !schemaTagSet.has(t.toLowerCase()));

  return (
    <div className="tag-picker">
      {(tagSchema?.groups ?? []).map((group) => (
        <div key={group.id} className="tag-picker-group">
          <div className="tag-picker-label">{group.label}</div>
          <div className="tag-picker-chips">
            {group.tags.map((tag) => {
              const isActive = selectedSet.has(tag.toLowerCase());
              return (
                <button
                  key={tag}
                  type="button"
                  className={`pill ${group.id === "platform" ? "pill-platform" : ""} ${
                    isActive ? "active" : ""
                  }`}
                  onClick={() => toggle(tag)}
                >
                  {tag}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {customSelected.length > 0 && (
        <div className="tag-picker-group">
          <div className="tag-picker-label">Custom Tags</div>
          <div className="tag-picker-chips">
            {customSelected.map((tag) => (
              <button
                key={tag}
                type="button"
                className="pill active"
                onClick={() => toggle(tag)}
              >
                {tag} &times;
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
        <input
          className="input"
          style={{ padding: "6px 10px", fontSize: 13 }}
          placeholder="Add custom tag..."
          value={customTag}
          onChange={(e) => setCustomTag(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addCustom();
            }
          }}
        />
        <button type="button" className="btn btn-sm" onClick={addCustom}>
          + Add Tag
        </button>
      </div>
    </div>
  );
}
