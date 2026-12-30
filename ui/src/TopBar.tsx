import { getCurrentWindow } from '@tauri-apps/api/window';
import type { ReactNode } from 'react';

interface Props {
  onBack?: () => void;
  onSettings?: () => void;
}

/** The bar over every page. Its empty part moves the window, which has no title bar of its own. */
export function TopBar({ onBack, onSettings }: Props) {
  return (
    <header className="top-bar" data-tauri-drag-region>
      {onBack && (
        <RoundButton label="Back" className="glass" onClick={onBack}>
          <path d="M14.5 5.5 8 12l6.5 6.5" />
        </RoundButton>
      )}
      <span className="spacer" data-tauri-drag-region />
      {onSettings && (
        <RoundButton label="Settings" className="glass" onClick={onSettings}>
          <path d="M4 7.5h9m5 0h2M4 16.5h2m5 0h9" />
          <circle cx="15.5" cy="7.5" r="2.5" />
          <circle cx="8.5" cy="16.5" r="2.5" />
        </RoundButton>
      )}
      <div className="window-buttons">
        <RoundButton label="Minimize" onClick={() => void getCurrentWindow().minimize()}>
          <path d="M6 12h12" />
        </RoundButton>
        <RoundButton label="Maximize" onClick={() => void getCurrentWindow().toggleMaximize()}>
          <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
        </RoundButton>
        <RoundButton label="Close" onClick={() => void getCurrentWindow().close()}>
          <path d="m7 7 10 10M17 7 7 17" />
        </RoundButton>
      </div>
    </header>
  );
}

function RoundButton(props: { label: string; className?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className={`round-button ${props.className ?? ''}`}
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {props.children}
      </svg>
    </button>
  );
}
