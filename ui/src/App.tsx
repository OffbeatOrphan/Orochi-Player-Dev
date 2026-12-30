import { useEffect, useState } from 'react';
import { SearchPage } from './SearchPage';
import { SetupPage } from './SetupPage';
import { setupState, type SetupState } from './titan';
import { TopBar } from './TopBar';

export function App() {
  const [setup, setSetup] = useState<SetupState>();
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    void setupState().then(setSetup);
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
