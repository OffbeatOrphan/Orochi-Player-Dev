import { useContext, useEffect, useState } from 'react';
import { SaveCount } from './SaveCount';

interface Source<T> {
  saved: () => Promise<T | null>;
  fresh: () => Promise<T>;
}

interface Shown<T> {
  value?: T;
  problem?: string;
}

/**
 * Shows what is saved at once and replaces it when the fresh answer comes. `name` says what is shown: when it changes,
 * a late answer to the old one is dropped. A problem is told only when there is nothing saved to show.
 * After new settings it asks again: what is shown stays until the answer, but an old problem goes at once.
 */
export function useSavedThenFresh<T>(name: string | null, { saved, fresh }: Source<T>, delay = 0): Shown<T> {
  const saves = useContext(SaveCount);
  const [shown, setShown] = useState<Shown<T> & { name: string | null; saves: number }>({ name: null, saves });

  useEffect(() => {
    if (name === null) return;
    let current = true;
    const show = (next: Shown<T>) => current && setShown({ name, saves, ...next });
    let value: T | undefined;

    void saved().then((answer) => {
      if (answer === null || value !== undefined) return;
      value = answer;
      show({ value });
    });
    const timer = setTimeout(() => {
      fresh().then(
        (answer) => {
          value = answer;
          show({ value });
        },
        (problem) => value === undefined && show({ problem: String(problem) }),
      );
    }, delay);

    return () => {
      current = false;
      clearTimeout(timer);
    };
    // `name` stands for both calls.
  }, [name, saves]);

  const old = shown.name !== name || (shown.problem !== undefined && shown.saves !== saves);
  return old ? {} : shown;
}
