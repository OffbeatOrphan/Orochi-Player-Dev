import { useState } from 'react';
import type { Title } from './titan';

/** Its space is reserved before the picture comes, and the name stands there when none does. */
export function Poster({ title }: { title: Title }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="poster">
      {title.poster && !failed ? (
        <img
          src={title.poster}
          alt=""
          width={184}
          height={276}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span aria-hidden="true">{title.name}</span>
      )}
    </span>
  );
}
