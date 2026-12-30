import { useEffect, useState } from 'react';
import { PlayButton, type Player } from './PlayButton';
import { leftOff, savedSeason, savedTitlePage, season, titlePage, type Choice, type Episode, type Season, type Title } from './titan';
import { useSavedThenFresh } from './useSavedThenFresh';

interface Props {
  title: Title;
  picked?: Choice['episode'];
  onPick: (episode: NonNullable<Choice['episode']>) => void;
  player: Player;
}

export function TitlePage({ title, picked, onPick, player }: Props) {
  const { value: page, problem } = useSavedThenFresh(`${title.kind}-${title.id}`, {
    saved: () => savedTitlePage(title),
    fresh: () => titlePage(title),
  });
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);
  /** Nothing of the series was ever started, so it opens on its first episode. */
  const [neverStarted, setNeverStarted] = useState(false);
  useEffect(() => {
    if (title.kind === 'movie' || picked) return;
    let current = true;
    leftOff(title.id)
      .catch(() => null)
      .then((episode) => {
        if (!current) return;
        if (episode) onPick(episode);
        else setNeverStarted(true);
      });
    return () => {
      current = false;
    };
    // Only when the page opens: after that the viewer picks.
  }, []);

  const ready = title.kind === 'movie' || picked;
  const choice = {
    kind: title.kind,
    id: title.id,
    name: title.name,
    episode: picked ?? null,
  };

  return (
    <main className="title-page">
      <div className="hero">
        {page?.backdrop && <img className="backdrop" src={page.backdrop} alt="" decoding="async" />}
        <div className="hero-words">
          <h1 className="logo">
            {page?.logo && !logoFailed ? (
              <img src={page.logo} alt={page.name} onError={() => setLogoFailed(true)} />
            ) : (
              title.name
            )}
          </h1>
          <p className="facts">{page?.facts.join(' · ')}</p>
          <button
            type="button"
            className={summaryOpen ? 'summary' : 'summary short'}
            aria-expanded={summaryOpen}
            onClick={() => setSummaryOpen(!summaryOpen)}
          >
            {page?.summary}
          </button>
          {ready ? (
            <PlayButton key={`${picked?.season}-${picked?.number}`} choice={choice} player={player} />
          ) : (
            // Keeps the button's space, so nothing moves when it comes.
            <button type="button" className="main-button" style={{ visibility: 'hidden' }} disabled>
              Play
            </button>
          )}
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
        </div>
      </div>
      {page && page.seasons.length > 0 && (picked || neverStarted) && (
        <Episodes id={title.id} seasons={page.seasons} picked={picked} onPick={onPick} />
      )}
    </main>
  );
}

interface EpisodesProps {
  id: number;
  seasons: Season[];
  picked?: Choice['episode'];
  onPick: (episode: Episode) => void;
}

function Episodes({ id, seasons, picked, onPick }: EpisodesProps) {
  const [open, setOpen] = useState(picked?.season ?? seasons[0].number);
  const [pickedBefore, setPickedBefore] = useState(picked);
  if (picked !== pickedBefore) {
    // A series that went on by itself also moves the list to its season. The first pick does not: the viewer may have
    // chosen another season before it came.
    setPickedBefore(picked);
    if (picked && pickedBefore) setOpen(picked.season);
  }
  const { value: episodes, problem } = useSavedThenFresh(`${id}-${open}`, {
    saved: () => savedSeason(id, open),
    fresh: () => season(id, open),
  });
  const first = episodes?.[0];
  useEffect(() => {
    if (!picked && first) onPick(first);
  }, [picked, first, onPick]);

  return (
    <section className="episodes" aria-label="Episodes">
      <select aria-label="Season" value={open} onChange={(event) => setOpen(Number(event.target.value))}>
        {seasons.map(({ number, name }) => (
          <option key={number} value={number}>
            {name}
          </option>
        ))}
      </select>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <ul>
        {episodes?.map((episode) => (
          <li key={episode.number}>
            <button
              type="button"
              className="episode"
              aria-pressed={episode.season === picked?.season && episode.number === picked.number}
              onClick={() => onPick(episode)}
            >
              <span className="still">
                {episode.still && <img src={episode.still} alt="" width={200} height={112} loading="lazy" decoding="async" />}
              </span>
              <span>
                <span className="episode-name">
                  {episode.number}. {episode.name}
                </span>
                <span className="episode-length">{episode.length}</span>
                <span className="episode-summary">{episode.summary}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
