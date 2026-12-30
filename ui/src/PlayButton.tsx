import { useEffect, useState } from 'react';
import { SourcesSheet } from './SourcesSheet';
import { place, play, prepare, type Choice, type Place } from './titan';

/** The page's one main button, and Sources beside it. It knows where the viewer stopped, and asks again when `mpv` has closed. */
export function PlayButton({ choice }: { choice: Choice }) {
  const [playing, setPlaying] = useState(false);
  const [stopped, setStopped] = useState<Place | null>(null);
  const [problem, setProblem] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const name = JSON.stringify(choice);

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
  }, [name]);

  async function press(source?: number) {
    setChoosing(false);
    setPlaying(true);
    setProblem(undefined);
    try {
      await play(choice, source);
    } catch (problem) {
      setProblem(String(problem));
    }
    setPlaying(false);
  }

  const episode = choice.episode && ` S${choice.episode.season} E${choice.episode.number}`;
  return (
    <>
      <button type="button" className="main-button" disabled={playing} onClick={() => press()}>
        {playing ? 'Playing…' : stopped ? `Resume${episode ?? ''} · ${left(stopped)} left` : `Play${episode ?? ''}`}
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
