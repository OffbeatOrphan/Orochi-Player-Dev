import { useEffect, useState } from 'react';
import { PlayButton, type Player } from './PlayButton';
import { leftOff, savedLeftOff, savedSeason, savedTitlePage, season, titlePage, type Choice, type Episode, type Season, type Title } from './titan';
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
  const { value: leftOffAt } = useSavedThenFresh(title.kind === 'series' ? `left-off-${title.id}` : null, {
    saved: () => savedLeftOff(title.id),
    fresh: () => leftOff(title.id),
  });
  const episode = picked ?? leftOffAt;
  /** Whatever the viewer does here is about the episode shown: from then on it is theirs, and no newer answer changes it. */
  const keep = () => {
    if (!picked && leftOffAt) onPick(leftOffAt);
  };

  const ready = title.kind === 'movie' || episode;
  const choice = {
    kind: title.kind,
    id: title.id,
    name: title.name,
    episode: episode ?? null,
  };

  return (
    <main className="title-page" onClickCapture={keep} onChangeCapture={keep}>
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
            <PlayButton key={`${episode?.season}-${episode?.number}`} choice={choice} player={player} />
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
      {page && page.seasons.length > 0 && leftOffAt !== undefined && (
        <Episodes id={title.id} seasons={page.seasons} picked={episode} onPick={onPick} />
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
  const pick = picked && `${picked.season}-${picked.number}`;
  const [pickBefore, setPickBefore] = useState(pick);
  if (pick !== pickBefore) {
    // A series that went on by itself, or a newer answer, also moves the list to its season. The first pick does not: the viewer may have
    // chosen another season before it came.
    setPickBefore(pick);
    if (picked && pickBefore) setOpen(picked.season);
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
