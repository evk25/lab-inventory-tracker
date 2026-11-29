import { useEffect, useState } from "react";

interface Props {
  className?: string;
  compact?: boolean;
}

type FullscreenDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type FullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

function getFullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

function isFullscreenSupported(): boolean {
  const doc = document as FullscreenDocument;
  const el = document.documentElement as FullscreenElement;
  return Boolean(
    (doc.fullscreenEnabled || doc.webkitFullscreenEnabled) &&
      (el.requestFullscreen || el.webkitRequestFullscreen)
  );
}

export function FullscreenButton({ className = "btn btn-sm", compact = false }: Props) {
  const [isFullscreen, setIsFullscreen] = useState<boolean>(() => Boolean(getFullscreenElement()));
  const [supported] = useState<boolean>(() => isFullscreenSupported());
  const isEmbedded = window.self !== window.top;

  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(getFullscreenElement()));
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      document.removeEventListener("webkitfullscreenchange", sync);
    };
  }, []);

  const handleToggle = async () => {
    const doc = document as FullscreenDocument;
    const el = document.documentElement as FullscreenElement;

    if (getFullscreenElement()) {
      try {
        if (doc.exitFullscreen) {
          await doc.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
      } catch {
        // Ignore exit errors
      }
      return;
    }

    if (supported) {
      try {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        }
        return;
      } catch {
        // Fall through to opening a standalone tab if embedded iframe blocks fullscreen
      }
    }

    if (isEmbedded) {
      window.open(window.location.href, "_blank", "noopener,noreferrer");
    }
  };

  if (!supported && !isEmbedded) {
    return null;
  }

  const label = isFullscreen
    ? compact
      ? "Exit"
      : "Exit Fullscreen"
    : supported
      ? compact
        ? "Full"
        : "Fullscreen"
      : compact
        ? "Open"
        : "Open Full Tab";

  return (
    <button
      type="button"
      className={className}
      onClick={handleToggle}
      title={isFullscreen ? "Exit fullscreen (Esc)" : "Expand to fullscreen"}
      aria-label={isFullscreen ? "Exit fullscreen" : "Expand to fullscreen"}
    >
      <span aria-hidden="true">{isFullscreen ? "⤢" : "⛶"}</span> {label}
    </button>
  );
}
