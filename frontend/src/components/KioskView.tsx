import { useState } from "react";
import type { BootstrapData } from "../types";
import { PartTransferWorkspace } from "./PartTransferWorkspace";

interface Props {
  data: BootstrapData;
  onAllocate: (itemId: string, projectId: string, delta: number, source: string) => void;
  onConsume: (itemId: string, projectId: string, quantity: number, source: string) => void;
  onCreateProject: (name: string, options?: { is_incomplete?: boolean }) => void;
  onNotify?: (message: string) => void;
}

export function KioskView({
  data,
  onAllocate,
  onConsume,
  onCreateProject,
  onNotify,
}: Props) {
  const [kioskTab, setKioskTab] = useState<"checkout" | "checkin">("checkout");

  return (
    <div className="kiosk-shell">
      <div className="kiosk-topbar" role="tablist" aria-label="Kiosk Mode">
        <button
          type="button"
          role="tab"
          aria-selected={kioskTab === "checkout"}
          className={`kiosk-nav-btn ${kioskTab === "checkout" ? "active" : ""}`}
          onClick={() => setKioskTab("checkout")}
        >
          Lab Inventory
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kioskTab === "checkin"}
          className={`kiosk-nav-btn ${kioskTab === "checkin" ? "active" : ""}`}
          onClick={() => setKioskTab("checkin")}
        >
          Modify Project Items
        </button>
      </div>

      <PartTransferWorkspace
        variant="kiosk"
        sourceLabel="Kiosk"
        data={data}
        kioskTab={kioskTab}
        onKioskTabChange={setKioskTab}
        onAllocate={onAllocate}
        onConsume={onConsume}
        onCreateProject={onCreateProject}
        onNotify={onNotify}
      />
    </div>
  );
}
