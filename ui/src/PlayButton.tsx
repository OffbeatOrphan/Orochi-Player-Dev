import { useContext, useEffect, useState } from 'react';
import { SaveCount } from './SaveCount';
import { SourcesSheet } from './SourcesSheet';
import { place, prepare, sameChoice, type Choice, type Place, type PlayProblem } from './titan';

/** The one thing that plays at a time, whichever page is open. */
export interface Player {
  playing?: Choice;
  failed?: PlayProblem;
  start: (choice: Choice, source?: number) => void;
}

/** The page's one main button, and Sources beside it. It knows where the viewer stopped, and asks again when `mpv` has closed. */
export function PlayButton({ choice, player }: { choice: Choice; player: Player }) {
  const playing = player.playing !== undefined;
  const [stopped, setStopped] = useState<Place | null>(null);
  const [choosing, setChoosing] = useState(false);
  const name = JSON.stringify(choice);
  const saves = useContext(SaveCount);

  useEffect(() => {
    if (playing) return;
    let current = true;
    void place(JSON.parse(name) as Choice).then((found) => current && setStopped(found));
    return () => {
      current = false;
    };
  }, [name, playing]);

  useEffect(() => {
    // A problem here is told when Play is pressed.
    prepare(JSON.parse(name) as Choice).catch(() => {});
  }, [name, saves]);

  function press(source?: number) {
    setChoosing(false);
    player.start(choice, source);
  }

  const problem = player.failed && sameChoice(player.failed.last, choice) && player.failed.problem;
  const episode = choice.episode && ` S${choice.episode.season} E${choice.episode.number}`;
  function label() {
    if (player.playing) return sameChoice(player.playing, choice) ? 'Playing…' : 'Something else is playing';
    return stopped ? `Resume${episode ?? ''} · ${left(stopped)} left` : `Play${episode ?? ''}`;
  }

  return (
    <>
      <button type="button" className="main-button" disabled={playing} onClick={() => press()}>
        {label()}
      </button>
      <button type="button" className="second-button" disabled={playing} onClick={() => setChoosing(true)}>
        Sources
      </button>
      {choosing && <SourcesSheet choice={choice} onPick={press} onClose={() => setChoosing(false)} />}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

function left({ at, of }: Place) {
  const minutes = Math.max(1, Math.round((of - at) / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
