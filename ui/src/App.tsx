import { useEffect, useRef, useState } from 'react';
import { SearchPage } from './SearchPage';
import { SetupPage } from './SetupPage';
import { setupState, type SetupState, type Title } from './titan';
import { TitlePage } from './TitlePage';
import { TopBar } from './TopBar';

const READ_FAILED: SetupState = {
  ready: false,
  kaijuHost: null,
  problem: "Your saved settings can't be read. Fill them in again.",
};

export function App() {
  const [setup, setSetup] = useState<SetupState>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [title, setTitle] = useState<Title>();
  /** Where the search page was left: how far down, and on which card. */
  const left = useRef({ scroll: 0, focus: null as HTMLElement | null });

  useEffect(() => {
    let active = true;
    void setupState()
      .then((state) => {
        if (active) setSetup(state);
      })
      .catch(() => {
        if (active) setSetup(READ_FAILED);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (title) {
      window.scrollTo(0, 0);
      return;
    }
    left.current.focus?.focus({ preventScroll: true });
    window.scrollTo(0, left.current.scroll);
  }, [title]);

  if (!setup) return <TopBar />;

  const settingUp = settingsOpen || !setup.ready;
  const back = settingsOpen ? () => setSettingsOpen(false) : title && (() => setTitle(undefined));
  return (
    <div onKeyDown={(event) => event.key === 'Escape' && back?.()}>
      <TopBar onBack={back} onSettings={settingUp ? undefined : () => setSettingsOpen(true)} />
      {settingUp && (
        <SetupPage
          setup={setup}
          onSaved={(saved) => {
            setSetup(saved);
            setSettingsOpen(false);
          }}
        />
      )}
      {setup.ready && (
        <div hidden={settingUp || title !== undefined}>
          <SearchPage
            onPick={(picked) => {
              left.current = { scroll: window.scrollY, focus: document.activeElement as HTMLElement };
              setTitle(picked);
            }}
          />
        </div>
      )}
      {title && (
        <div hidden={settingUp}>
          <TitlePage key={`${title.kind}-${title.id}`} title={title} />
        </div>
      )}
    </div>
  );
}
