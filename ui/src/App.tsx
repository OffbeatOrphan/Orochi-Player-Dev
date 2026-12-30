import { useEffect, useState } from 'react';
import { SearchPage } from './SearchPage';
import { SetupPage } from './SetupPage';
import { setupState, type SetupState } from './titan';
import { TopBar } from './TopBar';

const READ_FAILED: SetupState = {
  ready: false,
  kaijuHost: null,
  problem: "Your saved settings can't be read. Fill them in again.",
};

export function App() {
  const [setup, setSetup] = useState<SetupState>();
  const [settingsOpen, setSettingsOpen] = useState(false);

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

  if (!setup) return <TopBar />;

  const settingUp = settingsOpen || !setup.ready;
  return (
    <>
      <TopBar
        onBack={settingUp && setup.ready ? () => setSettingsOpen(false) : undefined}
        onSettings={settingUp ? undefined : () => setSettingsOpen(true)}
      />
      {settingUp ? (
        <SetupPage
          setup={setup}
          onSaved={(saved) => {
            setSetup(saved);
            setSettingsOpen(false);
          }}
        />
      ) : (
        <SearchPage />
      )}
    </>
  );
}
