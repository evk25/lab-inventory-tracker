import { useState } from "react";
import type { BootstrapData } from "../types";
import { PartTransferWorkspace } from "./PartTransferWorkspace";

interface Props {
  data: BootstrapData;
  lastSyncedAt?: string | null;
  onAllocate: (itemId: string, projectId: string, delta: number, source: string) => void;
  onConsume: (itemId: string, projectId: string, quantity: number, source: string) => void;
  onCreateProject: (name: string, options?: { is_incomplete?: boolean }) => void;
  onNotify?: (message: string) => void;
}

export function KioskView({
  data,
  lastSyncedAt,
  onAllocate,
  onConsume,
  onCreateProject,
  onNotify,
}: Props) {
  const [kioskTab, setKioskTab] = useState<"checkout" | "checkin">("checkout");

  return (
    <div className="kiosk-shell">
      <PartTransferWorkspace
        variant="kiosk"
        sourceLabel="Kiosk"
        data={data}
        lastSyncedAt={lastSyncedAt}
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
