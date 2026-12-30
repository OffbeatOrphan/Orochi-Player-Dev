import { useEffect, useState } from 'react';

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
 */
export function useSavedThenFresh<T>(name: string | null, { saved, fresh }: Source<T>, delay = 0): Shown<T> {
  const [shown, setShown] = useState<Shown<T> & { name: string | null }>({ name: null });

  useEffect(() => {
    if (name === null) return;
    let current = true;
    const show = (next: Shown<T>) => current && setShown({ name, ...next });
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
  }, [name]);

  return shown.name === name ? shown : {};
}
