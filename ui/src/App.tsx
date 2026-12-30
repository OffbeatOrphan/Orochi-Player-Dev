import { useEffect, useRef, useState } from 'react';
import { SaveCount } from './SaveCount';
import { SearchPage } from './SearchPage';
import { SetupPage } from './SetupPage';
import { play, sameChoice, setupState, type Choice, type PlayProblem, type SetupState, type Title } from './titan';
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
  const [saves, setSaves] = useState(0);
  /** The open title page, and the episode its button plays. */
  const [opened, setOpened] = useState<{ title: Title; picked?: Choice['episode'] }>();
  const title = opened?.title;
  /** Kept here because `mpv` stays open whichever page the viewer goes to. */
  const [playing, setPlaying] = useState<Choice>();
  const [failed, setFailed] = useState<PlayProblem>();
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

  async function start(choice: Choice, source?: number) {
    setPlaying(choice);
    setFailed(undefined);
    let last = choice;
    try {
      last = await play(choice, source);
    } catch (failure) {
      // The window itself can fail too, and then says only words, or nothing.
      const said = failure ?? 'The video did not play. Try again.';
      const { last: at = choice, problem = String(said) } = said as Partial<PlayProblem>;
      last = at;
      setFailed({ last, problem });
    } finally {
      setPlaying(undefined);
    }
    if (!sameChoice(last, choice)) {
      setOpened((now) =>
        now?.title.kind === last.kind && now.title.id === last.id ? { ...now, picked: last.episode } : now,
      );
    }
  }

  if (!setup) return <TopBar />;

  const settingUp = settingsOpen || !setup.ready;
  const back = settingsOpen ? () => setSettingsOpen(false) : title && (() => setOpened(undefined));
  return (
    <SaveCount value={saves}>
      <div onKeyDown={(event) => event.key === 'Escape' && back?.()}>
        <TopBar onBack={back} onSettings={settingUp ? undefined : () => setSettingsOpen(true)} />
        {settingUp && (
          <SetupPage
            setup={setup}
            onSaved={(saved) => {
              setSetup(saved);
              setSaves((before) => before + 1);
              setFailed(undefined);
            }}
            onClose={() => setSettingsOpen(false)}
          />
        )}
        {setup.ready && (
          <div hidden={settingUp || title !== undefined}>
            <SearchPage
              onPick={(picked) => {
                left.current = { scroll: window.scrollY, focus: document.activeElement as HTMLElement };
                setOpened({ title: picked });
              }}
            />
          </div>
        )}
        {title && (
          <div hidden={settingUp}>
            <TitlePage
              key={`${title.kind}-${title.id}`}
              title={title}
              picked={opened.picked}
              onPick={({ season, number }) =>
                // The first episode can come just as the viewer goes back: that must not open the page again.
                setOpened((now) => (now?.title === title ? { title, picked: { season, number } } : now))
              }
              player={{ playing, failed, start }}
            />
          </div>
        )}
      </div>
    </SaveCount>
  );
}
