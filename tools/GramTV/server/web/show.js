// The page of one show: what it is about, its seasons and episodes, where to start, which seasons to skip, and picking one episode for a slot.
import { timesOf } from './block-words.js';
import { weekday } from './dates.js';
import { closed, opened } from './layers.js';
import { get, icon, make, messageLine, post } from './page.js';
import { starButton } from './plan.js';
import { poster } from './poster.js';
import { ringButton } from './safety-net.js';
import { say } from './said.js';

const CHECK_MESSAGES = {
  'no-link': 'Add the install link of Codename: Kaiju in Settings first.',
  refused: 'Codename: Kaiju refused the install link. Update it in Settings.',
  away: 'Codename: Kaiju did not answer. Try again in a minute.',
  outdated: 'Codename: Kaiju needs an update before episodes can be checked.',
  busy: 'The TV is using Codename: Kaiju right now. Try again in a moment.',
  unknown: 'Could not tell right now. Try again in a bit.',
};

/** Formats `1994-03-15` as `Mar 15, 1994`, or returns '' if empty. */
function shortDate(date) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(`${date}T12:00`);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** The block fields the show page displays; used so background polling does not rebuild the DOM when nothing changed. */
function blockKey(block) {
  if (!block) return '';
  const { id, date, start, end, over, pick } = block;
  return JSON.stringify([id, date, start, end, over, pick ?? null]);
}

/**
 * Mounts the show sheet inside `place`.
 * `on`: `{ changed(), takeBack(undo) }` to refresh the calendar and reuse the schedule's Undo.
 */
export function makeShowPage(place, on) {
  /** `{ show, block, info, failed, season, skipMode, checking: Set<string> }`, null while closed. */
  let state = null;

  const sheet = make('div', { className: 'sheet show-sheet' });
  const closeBtn = make('button', { type: 'button', className: 'round-button close', ariaLabel: 'Close', title: 'Close', onclick: shut }, icon('close'));
  const body = make('div', { className: 'show-body' });
  const status = messageLine();
  sheet.append(closeBtn, status, body);
  place.append(sheet);

  function open(show, block = null) {
    const current = { show, block, info: null, failed: false, season: block?.pick?.season ?? null, skipMode: false, checking: new Set() };
    state = current;
    place.hidden = false;
    status.say('');
    opened(sheet, shut);
    draw();
    closeBtn.focus();
    get(`/api/show?id=${encodeURIComponent(show.id)}&about=1`).then(
      (info) => {
        if (state !== current) return;
        current.info = info;
        if (current.season === null) current.season = current.block?.pick?.season ?? info.next?.season ?? info.episodes[0]?.season ?? 1;
        draw();
      },
      (error) => {
        if (state !== current) return;
        current.failed = true;
        status.say(error.message, 'bad');
        draw();
      },
    );
  }

  function shut() {
    if (!state) return;
    state = null;
    place.hidden = true;
    closed(sheet);
  }

  /** Updates the open block reference after a calendar refresh, redrawing only when the block actually changed. */
  function sync(blocks) {
    if (!state?.block) return;
    const fresh = blocks.find(({ id }) => id === state.block.id) ?? null;
    if (blockKey(fresh) === blockKey(state.block)) return;
    state.block = fresh;
    draw();
  }

  async function reloadInfo(expectedShowId) {
    const current = state;
    if (!current || current.show.id !== expectedShowId) return;
    try {
      const info = await get(`/api/show?id=${encodeURIComponent(expectedShowId)}&about=1`);
      if (state !== current) return;
      current.info = info;
      draw();
    } catch {
      // Leave what is shown on screen.
    }
  }

  async function setStart(season, episode) {
    const current = state;
    if (!current?.info) return;
    const { id, name } = current.info;
    status.say('');
    try {
      const { next, skipped, previous, previousSkipped } = await post('/api/show/start', { showId: id, season, episode, skipEarlier: true });
      if (state === current) {
        current.info.next = next;
        current.info.skipped = skipped;
        delete current.info.checks[`${season}:${episode}`];
        draw();
      }
      const newlySkipped = skipped.filter((s) => s < season && !previousSkipped.includes(s));
      const skipNote = newlySkipped.length
        ? newlySkipped.length === 1
          ? ` (season ${newlySkipped[0]} skipped)`
          : ` (seasons ${newlySkipped[0]} to ${newlySkipped.at(-1)} skipped)`
        : '';
      say(
        `Next up for ${name}: Season ${next.season}, episode ${next.episode}${skipNote}.`,
        async () => {
          await post('/api/show/skip', { showId: id, skipped: previousSkipped });
          if (previous) await post('/api/show/start', { showId: id, season: previous.season, episode: previous.episode, skipEarlier: false });
          await on.changed();
          await reloadInfo(id);
        },
      );
      await on.changed();
    } catch (error) {
      if (state === current) status.say(error.message, 'bad');
    }
  }

  async function toggleSkip(season, isSkipped) {
    const current = state;
    if (!current?.info) return;
    const { id, name, skipped } = current.info;
    const wanted = isSkipped ? [...new Set([...skipped, season])] : skipped.filter((s) => s !== season);
    status.say('');
    try {
      const { skipped: nowSkipped, next, previousSkipped, previousPointer } = await post('/api/show/skip', { showId: id, skipped: wanted });
      if (state === current) {
        current.info.skipped = nowSkipped;
        current.info.next = next;
        draw();
      }
      say(
        isSkipped ? `Season ${season} of ${name} is skipped.` : `Season ${season} of ${name} is back on.`,
        async () => {
          await post('/api/show/skip', { showId: id, skipped: previousSkipped });
          if (previousPointer) await post('/api/show/start', { showId: id, season: previousPointer.season, episode: previousPointer.episode, skipEarlier: false });
          await on.changed();
          await reloadInfo(id);
        },
      );
      await on.changed();
    } catch (error) {
      if (state === current) {
        status.say(error.message, 'bad');
        draw();
      }
    }
  }

  async function pickForBlock(season, episode) {
    const current = state;
    if (!current?.block) return;
    const { block } = current;
    const showId = current.show.id;
    const clearing = season === null && episode === null;
    status.say('');
    try {
      const { block: updated, undo } = await post('/api/blocks/pick', { id: block.id, season, episode });
      if (state === current) {
        current.block = updated;
        if (!clearing && current.info) delete current.info.checks[`${season}:${episode}`];
        draw();
      }
      const when = `${weekday(block.date)}, ${timesOf(block)}`;
      say(
        clearing ? `${when} is back to normal order.` : `Picked for ${when}: Season ${season}, episode ${episode}.`,
        async () => {
          await on.takeBack(undo);
          await reloadInfo(showId);
        },
      );
      await on.changed();
    } catch (error) {
      if (state === current) status.say(error.message, 'bad');
    }
  }

  async function checkOne(season, episode) {
    const current = state;
    if (!current?.info) return;
    const showId = current.info.id;
    const key = `${season}:${episode}`;
    if (current.checking.has(key)) return;
    current.checking.add(key);
    status.say('');
    draw();
    say(`Checking ${current.info.name}, Season ${season}, episode ${episode} with Codename: Kaiju…`);
    try {
      const { state: result } = await post('/api/check', { showId, season, episode });
      if (state === current && current.info) {
        if (result === 'available') {
          current.info.checks[key] = true;
          say(`✓ Ready: ${current.info.name}, Season ${season}, episode ${episode}.`);
        } else if (result === 'nothing') {
          current.info.checks[key] = false;
          say(`Nothing found for ${current.info.name}, Season ${season}, episode ${episode}.`, null, 'bad');
        } else {
          const msg = CHECK_MESSAGES[result] ?? CHECK_MESSAGES.unknown;
          const isBad = ['refused', 'outdated'].includes(result);
          const kind = isBad ? 'bad' : 'quiet';
          status.say(msg, kind);
          say(msg, null, isBad ? 'bad' : '');
        }
      }
      await on.changed();
    } catch (error) {
      if (state === current) status.say(error.message, 'bad');
      say(error.message, null, 'bad');
    } finally {
      current.checking.delete(key);
      if (state === current) draw();
    }
  }

  function draw() {
    if (!state) return;
    const { show, block, info, failed, skipMode } = state;
    const canPick = Boolean(block && !block.over);

    const headPoster = make('div', { className: 'show-poster' }, poster(show));
    const title = make('h2', {}, info?.name ?? show.name);

    const seasons = info ? [...new Set(info.episodes.map(({ season }) => season))].sort((a, b) => a - b) : [];
    const metaParts = [];
    if (info?.year || show.year) metaParts.push(info?.year || show.year);
    if (seasons.length) metaParts.push(`${seasons.length} ${seasons.length === 1 ? 'season' : 'seasons'}`);
    if (info) metaParts.push(`${info.episodes.length} ${info.episodes.length === 1 ? 'episode' : 'episodes'}`);
    if (info?.minutes) metaParts.push(`about ${info.minutes} min`);
    const meta = make('p', { className: 'quiet show-meta' }, metaParts.join(' · '));

    const description = info?.about?.text ? make('p', { className: 'show-about' }, info.about.text) : '';
    const nextEp = info && info.episodes.find(({ season, episode }) => season === info.next.season && episode === info.next.episode);
    const nextLine = nextEp
      ? make(
          'p',
          { className: 'show-next' },
          make('span', { className: 'pill next-pill' }, 'Next up'),
          ` Season ${nextEp.season}, Episode ${nextEp.episode}: ${nextEp.title}`,
        )
      : '';
    const marks = make('div', { className: 'panel-marks' }, starButton(show, 'Favorite'), ringButton(show, 'Safety net'));
    const hero = make('div', { className: 'show-hero' }, headPoster, make('div', { className: 'show-hero-info' }, title, meta, marks, description, nextLine));

    if (!info) {
      body.replaceChildren(hero, failed ? '' : make('p', { className: 'quiet show-loading' }, 'Loading seasons and episodes…'));
      return;
    }

    // Banner when opened for a specific block on the calendar.
    let banner = '';
    if (canPick) {
      const activePick = block.pick && !block.pick.used ? block.pick : null;
      const pickedEp = activePick && info.episodes.find(({ season, episode }) => season === activePick.season && episode === activePick.episode);
      banner = make(
        'div',
        { className: 'slot-banner' },
        make(
          'div',
          {},
          make('strong', {}, `Slot: ${weekday(block.date)}, ${timesOf(block)}`),
          make(
            'p',
            { className: 'quiet' },
            pickedEp
              ? `Picked to play first: Season ${pickedEp.season}, Episode ${pickedEp.episode} — ${pickedEp.title}`
              : 'Pick any episode below to play first in this slot. The show’s normal order stays where it is.',
          ),
        ),
        pickedEp ? make('button', { type: 'button', className: 'second-button', onclick: () => pickForBlock(null, null) }, 'Use normal order') : '',
      );
    }

    const activeSeason = seasons.includes(state.season) ? state.season : (seasons[0] ?? 1);
    state.season = activeSeason;

    // Quick season skipping: click the X on any season pill, or turn on "Click seasons to skip" and tap pills to turn them red.
    const skipModeBtn =
      seasons.length > 1
        ? make(
            'button',
            {
              type: 'button',
              className: skipMode ? 'second-button skip-mode-btn on' : 'second-button skip-mode-btn',
              ariaPressed: String(skipMode),
              onclick: () => {
                state.skipMode = !state.skipMode;
                status.say('');
                draw();
              },
            },
            skipMode ? 'Done skipping seasons' : 'Skip seasons…',
          )
        : '';

    const tabsHead = make(
      'div',
      { className: 'season-tabs-head' },
      make(
        'p',
        { className: 'quiet' },
        skipMode
          ? 'Click any season below to turn it red (skipped) or click a red one to bring it back.'
          : 'Click a season to view its episodes, or click ✕ on a season to skip it (red).',
      ),
      skipModeBtn,
    );

    const tabs = make(
      'div',
      { role: 'group', ariaLabel: 'Seasons', className: skipMode ? 'season-tabs skip-mode' : 'season-tabs' },
      ...seasons.map((s) => {
        const isSkipped = info.skipped.includes(s);
        const isActive = s === activeSeason;
        const isLastUnskipped = !isSkipped && seasons.length - info.skipped.length <= 1;

        if (skipMode) {
          return make(
            'button',
            {
              type: 'button',
              className: `season-pill-btn${isSkipped ? ' skipped' : ''}`,
              ariaPressed: String(isSkipped),
              disabled: isLastUnskipped,
              title: isLastUnskipped ? 'Keep at least one season' : isSkipped ? `Bring season ${s} back` : `Skip season ${s}`,
              onclick: () => toggleSkip(s, !isSkipped),
            },
            `Season ${s}`,
          );
        }

        const viewBtn = make(
          'button',
          {
            type: 'button',
            className: 'season-pill-main',
            ariaPressed: String(isActive),
            onclick: () => {
              state.season = s;
              status.say('');
              draw();
            },
          },
          `Season ${s}`,
        );
        const quickSkip =
          seasons.length > 1
            ? make(
                'button',
                {
                  type: 'button',
                  className: 'season-pill-skip',
                  disabled: isLastUnskipped,
                  ariaLabel: isSkipped ? `Include season ${s}` : `Skip season ${s}`,
                  title: isLastUnskipped ? 'Keep at least one season' : isSkipped ? `Bring season ${s} back` : `Skip season ${s}`,
                  onclick: () => toggleSkip(s, !isSkipped),
                },
                isSkipped ? '+' : '✕',
              )
            : '';

        return make('span', { className: `season-pill${isActive ? ' active' : ''}${isSkipped ? ' skipped' : ''}` }, viewBtn, quickSkip);
      }),
    );

    const seasonEpisodes = info.episodes.filter(({ season }) => season === activeSeason);
    const isSeasonSkipped = info.skipped.includes(activeSeason);
    const isOnlyUnskipped = !isSeasonSkipped && seasons.length - info.skipped.length <= 1;
    const readyCount = seasonEpisodes.filter(({ season, episode }) => info.checks[`${season}:${episode}`] === true).length;
    const watchedCount = seasonEpisodes.filter(({ season, episode }) => Boolean(info.seen[`${season}:${episode}`])).length;

    const summaryBits = [`${seasonEpisodes.length} ${seasonEpisodes.length === 1 ? 'episode' : 'episodes'}`];
    if (isSeasonSkipped) summaryBits.push('skipped');
    if (readyCount) summaryBits.push(`${readyCount} ready`);
    if (watchedCount) summaryBits.push(`${watchedCount} watched`);

    const skipSwitch = make('input', {
      type: 'checkbox',
      role: 'switch',
      name: `skip-season-${activeSeason}`,
      checked: isSeasonSkipped,
      disabled: isOnlyUnskipped,
      onchange: () => toggleSkip(activeSeason, skipSwitch.checked),
    });
    const skipLabel = make(
      'label',
      { className: 'tick', title: isOnlyUnskipped ? 'Keep at least one season' : `Skip season ${activeSeason} in normal order` },
      skipSwitch,
      `Skip season ${activeSeason}`,
    );

    const firstOfSeason = seasonEpisodes[0];
    const isAlreadySeasonStart = firstOfSeason && info.next.season === firstOfSeason.season && info.next.episode === firstOfSeason.episode;
    const startSeasonBtn =
      firstOfSeason && !isAlreadySeasonStart
        ? make(
            'button',
            {
              type: 'button',
              className: 'second-button',
              title: activeSeason > seasons[0] ? `Start at season ${activeSeason} and skip earlier seasons` : `Start at season ${activeSeason}`,
              onclick: () => setStart(firstOfSeason.season, firstOfSeason.episode),
            },
            `Start at season ${activeSeason}`,
          )
        : '';

    const seasonBar = make(
      'div',
      { className: 'season-bar' },
      make('div', {}, make('h3', {}, `Season ${activeSeason}`), make('p', { className: isSeasonSkipped ? 'bad' : 'quiet' }, summaryBits.join(' · '))),
      make('div', { className: 'season-controls' }, startSeasonBtn, skipLabel),
    );

    const list = make(
      'ul',
      { className: isSeasonSkipped ? 'episode-list skipped-season' : 'episode-list' },
      ...seasonEpisodes.map((ep) => {
        const key = `${ep.season}:${ep.episode}`;
        const aboutEp = info.about?.episodes?.[key];
        const check = info.checks[key];
        const seenDate = info.seen[key];
        const isNext = info.next.season === ep.season && info.next.episode === ep.episode;
        const activePick = canPick && block.pick && !block.pick.used ? block.pick : null;
        const isPicked = Boolean(activePick && activePick.season === ep.season && activePick.episode === ep.episode);
        const isChecking = state.checking.has(key);

        const badges = [];
        if (isNext) badges.push(make('span', { className: 'pill next-pill' }, 'Next up'));
        if (isPicked) badges.push(make('span', { className: 'pill pick-pill' }, 'Picked for this slot'));
        if (check === true) badges.push(make('span', { className: 'good ep-status' }, '✓ Ready'));
        else if (check === false) badges.push(make('span', { className: 'bad ep-status' }, '✕ Nothing found'));
        if (seenDate) badges.push(make('span', { className: 'quiet ep-status' }, `Watched ${shortDate(seenDate)}`));

        const actions = [];
        if (canPick) {
          actions.push(
            isPicked
              ? make('button', { type: 'button', className: 'second-button', onclick: () => pickForBlock(null, null) }, 'Clear pick')
              : make('button', { type: 'button', className: 'main-button small-btn', onclick: () => pickForBlock(ep.season, ep.episode) }, 'Play in this slot'),
          );
        }
        if (!isNext) {
          actions.push(
            make(
              'button',
              {
                type: 'button',
                className: 'second-button',
                title: ep.season > seasons[0] ? `Start here and skip seasons before season ${ep.season}` : 'Start the show from this episode',
                onclick: () => setStart(ep.season, ep.episode),
              },
              'Start here',
            ),
          );
        }
        actions.push(
          make(
            'button',
            { type: 'button', className: isChecking ? 'link ep-checking' : 'link', disabled: isChecking, onclick: () => checkOne(ep.season, ep.episode) },
            isChecking ? 'Checking…' : check === undefined ? 'Check' : 'Check again',
          ),
        );

        const air = aboutEp?.date ? shortDate(aboutEp.date) : '';
        return make(
          'li',
          { className: `episode-row${isNext ? ' is-next' : ''}${isPicked ? ' is-picked' : ''}` },
          make(
            'div',
            { className: 'episode-main' },
            make(
              'div',
              { className: 'episode-top' },
              make('span', { className: 'ep-num' }, `E${ep.episode}`),
              make('strong', { className: 'ep-title' }, ep.title),
              air ? make('span', { className: 'quiet ep-date' }, air) : '',
              ...badges,
            ),
            aboutEp?.text ? make('p', { className: 'quiet episode-desc' }, aboutEp.text) : '',
          ),
          make('div', { className: 'episode-actions' }, ...actions),
        );
      }),
    );

    body.replaceChildren(hero, banner, tabsHead, tabs, seasonBar, list);
  }

  return { open, shut, sync, get showing() { return state?.show.id ?? null; } };
}
