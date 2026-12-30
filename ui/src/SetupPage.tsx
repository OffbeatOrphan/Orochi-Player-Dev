import { useState, type FormEvent } from 'react';
import { saveSetup, type SetupProblems, type SetupState } from './titan';

interface Props {
  setup: SetupState;
  onSaved: (setup: SetupState) => void;
}

const NO_PROBLEMS: SetupProblems = { installLink: null, tmdbKey: null, other: null };

export function SetupPage({ setup, onSaved }: Props) {
  const [installLink, setInstallLink] = useState('');
  const [tmdbKey, setTmdbKey] = useState('');
  const [problems, setProblems] = useState<SetupProblems>({ ...NO_PROBLEMS, other: setup.problem });
  const [checking, setChecking] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setChecking(true);
    setProblems(NO_PROBLEMS);
    try {
      onSaved(await saveSetup({ installLink, tmdbKey }));
    } catch (problems) {
      setProblems(problems as SetupProblems);
      setChecking(false);
    }
  }

  return (
    <main className="setup-page">
      <form onSubmit={save} noValidate>
        <h1>{setup.ready ? 'Settings' : 'Set up Orochi Player'}</h1>
        <Field
          id="install-link"
          label="Install link"
          hint={
            setup.kaijuHost
              ? `Saved, from ${setup.kaijuHost}. Paste a new link to change it.`
              : 'In Codename: Kaiju, open the Install page and copy the link for this screen.'
          }
          value={installLink}
          onChange={setInstallLink}
          problem={problems.installLink}
        />
        <Field
          id="tmdb-key"
          label="TMDB key"
          hint={
            setup.ready
              ? 'Saved. Paste a new key to change it.'
              : 'Free from themoviedb.org: open your account settings, then API. It brings the titles and pictures.'
          }
          value={tmdbKey}
          onChange={setTmdbKey}
          problem={problems.tmdbKey}
        />
        {problems.other && (
          <p className="problem" role="alert">
            {problems.other}
          </p>
        )}
        <button type="submit" className="main-button" disabled={checking}>
          {checking ? 'Checking…' : 'Save'}
        </button>
        <p className="credit">This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
      </form>
    </main>
  );
}

interface FieldProps {
  id: string;
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  problem: string | null;
}

/** Both fields are secret, so what is typed shows as dots. */
function Field({ id, label, hint, value, onChange, problem }: FieldProps) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={problem !== null}
        aria-describedby={problem ? `${id}-problem ${id}-hint` : `${id}-hint`}
      />
      {problem && (
        <p id={`${id}-problem`} className="problem" role="alert">
          {problem}
        </p>
      )}
      <p id={`${id}-hint`} className="hint">
        {hint}
      </p>
    </div>
  );
}
