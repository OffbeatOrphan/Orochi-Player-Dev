import { useEffect, useRef, useState } from 'react';
import { sources, type Choice, type Source } from './titan';

interface Props {
  choice: Choice;
  onPick: (source: number) => void;
  onClose: () => void;
}

/** Everything there is to play, over the title page. */
export function SourcesSheet({ choice, onPick, onClose }: Props) {
  const sheet = useRef<HTMLDialogElement>(null);
  const [found, setFound] = useState<Source[]>();
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    sheet.current!.showModal();
    let current = true;
    sources(choice).then(
      (list) => current && setFound(list),
      (problem) => current && setProblem(String(problem)),
    );
    return () => {
      current = false;
    };
    // One sheet shows the list of one choice.
  }, []);

  return (
    <dialog
      ref={sheet}
      className="sheet"
      aria-label="Sources"
      onClose={onClose}
      // Escape closes the sheet, not the page under it.
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.target === sheet.current && onClose()}
    >
      <div className="sheet-inside">
        <h2>Sources</h2>
        <button type="button" className="second-button" onClick={onClose}>
          Close
        </button>
        {!found && !problem && <p role="status">Looking for sources…</p>}
        {found?.length === 0 && <p role="status">Codename: Kaiju found nothing to play for this title.</p>}
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <ol>
          {found?.map((source, number) => (
            <li key={number}>
              <button type="button" className="source" onClick={() => onPick(number)}>
                <span className="source-name">{source.name}</span>
                <span className="source-details">{source.details}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </dialog>
  );
}
