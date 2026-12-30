// Written by `npm run calls` from the core's own answers. Change src-tauri/tests/app/calls.rs, not this.
import { assertType, describe, test } from 'vitest';
import type { Call, Commands } from './titan';

describe('ui/src/titan.ts is as the core answers (if not, change it, or change the core and run `npm run calls`)', () => {
test('left_off', () => {
assertType<Call<'left_off'>[]>([
  {
    "answers": null,
    "given": {
      "id": 1
    }
  },
  {
    "answers": {
      "number": 1,
      "season": 1
    },
    "given": {
      "id": 1
    }
  }
]);
});

test('place', () => {
assertType<Call<'place'>[]>([
  {
    "answers": null,
    "given": {
      "choice": {
        "episode": null,
        "id": 1,
        "kind": "movie",
        "name": "Dune"
      }
    }
  },
  {
    "answers": {
      "at": 4000.5,
      "of": 9000.0
    },
    "given": {
      "choice": {
        "episode": null,
        "id": 1,
        "kind": "movie",
        "name": "Dune"
      }
    }
  }
]);
});

test('play', () => {
assertType<Call<'play'>[]>([
  {
    "fails": {
      "last": {
        "episode": null,
        "id": 1,
        "kind": "movie",
        "name": "Dune"
      },
      "problem": "This list is too old. Open Sources again."
    },
    "given": {
      "choice": {
        "episode": null,
        "id": 1,
        "kind": "movie",
        "name": "Dune"
      },
      "source": 1
    }
  },
  {
    "answers": {
      "episode": null,
      "id": 1,
      "kind": "movie",
      "name": "Dune"
    },
    "given": {
      "choice": {
        "episode": null,
        "id": 1,
        "kind": "movie",
        "name": "Dune"
      }
    }
  },
  {
    "answers": {
      "episode": {
        "number": 1,
        "season": 1
      },
      "id": 1,
      "kind": "series",
      "name": "Severance"
    },
    "given": {
      "choice": {
        "episode": {
          "number": 1,
          "season": 1
        },
        "id": 1,
        "kind": "series",
        "name": "Severance"
      }
    }
  },
  {
    "fails": {
      "last": {
        "episode": {
          "number": 2,
          "season": 1
        },
        "id": 1,
        "kind": "series",
        "name": "Severance"
      },
      "problem": "Codename: Kaiju does not know this link. Copy a new one from the Install page."
    },
    "given": {
      "choice": {
        "episode": {
          "number": 2,
          "season": 1
        },
        "id": 1,
        "kind": "series",
        "name": "Severance"
      }
    }
  }
]);
});

test('prepare', () => {
assertType<Call<'prepare'>[]>([
  {
    "answers": null,
    "given": {
      "choice": {
        "episode": {
          "number": 1,
          "season": 1
        },
        "id": 1,
        "kind": "series",
        "name": "Severance"
      }
    }
  },
  {
    "fails": "Codename: Kaiju does not know this link. Copy a new one from the Install page.",
    "given": {
      "choice": {
        "episode": {
          "number": 2,
          "season": 1
        },
        "id": 1,
        "kind": "series",
        "name": "Severance"
      }
    }
  }
]);
});

test('save_setup', () => {
assertType<Call<'save_setup'>[]>([
  {
    "fails": {
      "installLink": "Paste your install link here.",
      "other": null,
      "tmdbKey": "Paste your TMDB key here."
    },
    "given": {
      "input": {
        "installLink": "",
        "tmdbKey": ""
      }
    }
  },
  {
    "answers": {
      "kaijuHost": "house:1337",
      "problem": null,
      "ready": true
    },
    "given": {
      "input": {
        "installLink": "http://house:1337/stremio/secret-link/manifest.json",
        "tmdbKey": "secretkey"
      }
    }
  },
  {
    "fails": {
      "installLink": null,
      "other": "Your settings could not be saved. Check that the disk is not full, then try again.",
      "tmdbKey": null
    },
    "given": {
      "input": {
        "installLink": "http://house:1337/stremio/secret-link/manifest.json",
        "tmdbKey": "secretkey"
      }
    }
  }
]);
});

test('saved_left_off', () => {
assertType<Call<'saved_left_off'>[]>([
  {
    "answers": null,
    "given": {
      "id": 1
    }
  },
  {
    "answers": {
      "number": 1,
      "season": 1
    },
    "given": {
      "id": 1
    }
  }
]);
});

test('saved_search', () => {
assertType<Call<'saved_search'>[]>([
  {
    "answers": null,
    "given": {
      "words": "dune"
    }
  },
  {
    "answers": [
      {
        "id": 1,
        "kind": "movie",
        "name": "Dune",
        "poster": "https://image.tmdb.org/t/p/w342/dune.jpg",
        "year": "2021"
      },
      {
        "id": 1,
        "kind": "series",
        "name": "Severance",
        "poster": null,
        "year": null
      }
    ],
    "given": {
      "words": "dune"
    }
  }
]);
});

test('saved_season', () => {
assertType<Call<'saved_season'>[]>([
  {
    "answers": null,
    "given": {
      "id": 1,
      "season": 1
    }
  },
  {
    "answers": [
      {
        "length": "57 min",
        "name": "Good News",
        "number": 1,
        "season": 1,
        "still": "https://image.tmdb.org/t/p/w300/still.jpg",
        "summary": "Mark leads."
      },
      {
        "length": null,
        "name": "Half Loop",
        "number": 2,
        "season": 1,
        "still": null,
        "summary": ""
      }
    ],
    "given": {
      "id": 1,
      "season": 1
    }
  }
]);
});

test('saved_title_page', () => {
assertType<Call<'saved_title_page'>[]>([
  {
    "answers": null,
    "given": {
      "id": 1,
      "kind": "movie"
    }
  },
  {
    "answers": {
      "backdrop": "https://image.tmdb.org/t/p/w1280/back.jpg",
      "facts": [
        "2021",
        "2 h 35 min",
        "Science Fiction",
        "Adventure",
        "7.8 on TMDB"
      ],
      "imdb": "tt1160419",
      "logo": "https://image.tmdb.org/t/p/w500/logo.png",
      "name": "Dune",
      "seasons": [],
      "summary": "Sand."
    },
    "given": {
      "id": 1,
      "kind": "movie"
    }
  }
]);
});

test('search', () => {
assertType<Call<'search'>[]>([
  {
    "answers": [
      {
        "id": 1,
        "kind": "movie",
        "name": "Dune",
        "poster": "https://image.tmdb.org/t/p/w342/dune.jpg",
        "year": "2021"
      },
      {
        "id": 1,
        "kind": "series",
        "name": "Severance",
        "poster": null,
        "year": null
      }
    ],
    "given": {
      "words": "dune"
    }
  },
  {
    "fails": "TMDB did not answer. Check your internet connection, then try again.",
    "given": {
      "words": "unknown"
    }
  }
]);
});

test('season', () => {
assertType<Call<'season'>[]>([
  {
    "answers": [
      {
        "length": "57 min",
        "name": "Good News",
        "number": 1,
        "season": 1,
        "still": "https://image.tmdb.org/t/p/w300/still.jpg",
        "summary": "Mark leads."
      },
      {
        "length": null,
        "name": "Half Loop",
        "number": 2,
        "season": 1,
        "still": null,
        "summary": ""
      }
    ],
    "given": {
      "id": 1,
      "season": 1
    }
  },
  {
    "fails": "TMDB did not answer. Check your internet connection, then try again.",
    "given": {
      "id": 1,
      "season": 9
    }
  }
]);
});

test('setup_state', () => {
assertType<Call<'setup_state'>[]>([
  {
    "answers": {
      "kaijuHost": null,
      "problem": null,
      "ready": false
    },
    "given": {}
  },
  {
    "answers": {
      "kaijuHost": null,
      "problem": "Your saved settings can't be read. Fill them in again.",
      "ready": false
    },
    "given": {}
  }
]);
});

test('sources', () => {
assertType<Call<'sources'>[]>([
  {
    "answers": [
      {
        "details": "Remux",
        "name": "4K"
      }
    ],
    "given": {
      "choice": {
        "episode": {
          "number": 1,
          "season": 1
        },
        "id": 1,
        "kind": "series",
        "name": "Severance"
      }
    }
  },
  {
    "fails": "Codename: Kaiju does not know this link. Copy a new one from the Install page.",
    "given": {
      "choice": {
        "episode": {
          "number": 2,
          "season": 1
        },
        "id": 1,
        "kind": "series",
        "name": "Severance"
      }
    }
  }
]);
});

test('title_page', () => {
assertType<Call<'title_page'>[]>([
  {
    "answers": {
      "backdrop": "https://image.tmdb.org/t/p/w1280/back.jpg",
      "facts": [
        "2021",
        "2 h 35 min",
        "Science Fiction",
        "Adventure",
        "7.8 on TMDB"
      ],
      "imdb": "tt1160419",
      "logo": "https://image.tmdb.org/t/p/w500/logo.png",
      "name": "Dune",
      "seasons": [],
      "summary": "Sand."
    },
    "given": {
      "id": 1,
      "kind": "movie"
    }
  },
  {
    "answers": {
      "backdrop": null,
      "facts": [
        "2022"
      ],
      "imdb": null,
      "logo": null,
      "name": "Severance",
      "seasons": [
        {
          "name": "Season 1",
          "number": 1
        },
        {
          "name": "Season 2",
          "number": 2
        },
        {
          "name": "Specials",
          "number": 0
        }
      ],
      "summary": "Work."
    },
    "given": {
      "id": 1,
      "kind": "series"
    }
  },
  {
    "fails": "TMDB did not answer. Check your internet connection, then try again.",
    "given": {
      "id": 2,
      "kind": "movie"
    }
  }
]);
});

test('warm_up', () => {
assertType<Call<'warm_up'>[]>([
  {
    "answers": null,
    "given": {}
  }
]);
});

test('no command is without its calls in src-tauri/tests/app/calls.rs', () => {
assertType<Record<keyof Commands, 0>>({ left_off: 0, place: 0, play: 0, prepare: 0, save_setup: 0, saved_left_off: 0, saved_search: 0, saved_season: 0, saved_title_page: 0, search: 0, season: 0, setup_state: 0, sources: 0, title_page: 0, warm_up: 0, });
});
});
