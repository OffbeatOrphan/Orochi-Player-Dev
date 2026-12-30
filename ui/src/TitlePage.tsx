import { useEffect, useState } from 'react';
import { PlayButton } from './PlayButton';
import { savedSeason, savedTitlePage, season, titlePage, type Episode, type Season, type Title } from './titan';
import { useSavedThenFresh } from './useSavedThenFresh';

export function TitlePage({ title }: { title: Title }) {
  const { value: page, problem } = useSavedThenFresh(`${title.kind}-${title.id}`, {
    saved: () => savedTitlePage(title),
    fresh: () => titlePage(title),
  });
  const [picked, setPicked] = useState<Episode>();
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);

  const ready = title.kind === 'movie' || picked !== undefined;
  const choice = {
    kind: title.kind,
    id: title.id,
    name: title.name,
    episode: picked ? { season: picked.season, number: picked.number } : null,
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
          {ready && <PlayButton key={`${picked?.season}-${picked?.number}`} choice={choice} />}
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
        </div>
      </div>
      {page && page.seasons.length > 0 && (
        <Episodes id={title.id} seasons={page.seasons} picked={picked} onPick={setPicked} />
      )}
    </main>
  );
}

interface EpisodesProps {
  id: number;
  seasons: Season[];
  picked?: Episode;
  onPick: (episode: Episode) => void;
}

function Episodes({ id, seasons, picked, onPick }: EpisodesProps) {
  const [open, setOpen] = useState(seasons[0].number);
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
